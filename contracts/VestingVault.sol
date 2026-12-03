// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title VestingVault
/// @notice Multi-beneficiary ERC-20 vesting vault supporting cliff, linear vesting, and revocation.
/// @dev Vault must hold sufficient unallocated tokens before creating each schedule.
///      Does not support fee-on-transfer or rebasing tokens.
contract VestingVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Schedule {
        address beneficiary;
        uint256 total;
        uint256 released;
        uint64 start;
        uint64 cliff;
        uint64 duration;
        uint64 revokedAt;
        bool revocable;
        bool revoked;
    }

    IERC20 public immutable token;
    uint256 public scheduleCount;
    uint256 public totalAllocated;

    mapping(uint256 => Schedule) public schedules;
    mapping(address => uint256[]) private _schedulesOf;

    error ZeroAddress();
    error ZeroAmount();
    error ZeroDuration();
    error CliffExceedsDuration(uint64 cliff, uint64 duration);
    error InsufficientUnallocatedBalance(uint256 available, uint256 required);
    error ScheduleNotFound(uint256 id);
    error NothingToRelease(uint256 id);
    error ScheduleNotRevocable(uint256 id);
    error ScheduleAlreadyRevoked(uint256 id);
    error NothingToWithdraw();

    event ScheduleCreated(
        uint256 indexed id,
        address indexed beneficiary,
        uint256 amount,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        bool revocable
    );
    event Released(uint256 indexed id, address indexed beneficiary, uint256 amount);
    event Revoked(uint256 indexed id, uint256 returnedToOwner);
    event UnallocatedWithdrawn(address indexed to, uint256 amount);

    /// @param token_ ERC-20 token managed by this vesting vault.
    constructor(IERC20 token_) Ownable(msg.sender) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Creates a vesting schedule backed by unallocated tokens already in the vault.
    /// @param beneficiary Address that will receive vested tokens.
    /// @param amount Total token amount promised under this schedule.
    /// @param start Unix timestamp (seconds) when vesting begins (may be in the past).
    /// @param cliff Seconds after `start` during which zero tokens vest.
    /// @param duration Total vesting duration in seconds from `start` (includes `cliff`).
    /// @param revocable Whether the owner can revoke unvested tokens later.
    /// @return id Newly assigned schedule ID (starts at 1).
    function createSchedule(
        address beneficiary,
        uint256 amount,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        bool revocable
    ) external onlyOwner returns (uint256 id) {
        if (beneficiary == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (duration == 0) revert ZeroDuration();
        if (cliff > duration) revert CliffExceedsDuration(cliff, duration);

        uint256 balance = token.balanceOf(address(this));
        uint256 available = balance > totalAllocated ? balance - totalAllocated : 0;
        if (available < amount) {
            revert InsufficientUnallocatedBalance(available, amount);
        }

        id = ++scheduleCount;
        schedules[id] = Schedule({
            beneficiary: beneficiary,
            total: amount,
            released: 0,
            start: start,
            cliff: cliff,
            duration: duration,
            revokedAt: 0,
            revocable: revocable,
            revoked: false
        });
        _schedulesOf[beneficiary].push(id);
        totalAllocated += amount;

        emit ScheduleCreated(id, beneficiary, amount, start, cliff, duration, revocable);
    }

    /// @notice Returns the total amount vested so far (or frozen at revocation time) for `id`.
    /// @param id Schedule ID.
    function vestedAmount(uint256 id) public view returns (uint256) {
        Schedule storage s = _getSchedule(id);
        return _vested(s);
    }

    /// @notice Returns how many tokens can currently be claimed via `release(id)`.
    /// @param id Schedule ID.
    function releasable(uint256 id) public view returns (uint256) {
        Schedule storage s = _getSchedule(id);
        return _vested(s) - s.released;
    }

    /// @notice Releases all currently claimable tokens for `id` to its beneficiary.
    /// @dev Callable by anyone; funds are always sent to `schedule.beneficiary`.
    /// @param id Schedule ID.
    function release(uint256 id) external nonReentrant {
        Schedule storage s = _getSchedule(id);
        uint256 amount = _vested(s) - s.released;
        if (amount == 0) revert NothingToRelease(id);

        // Effects before interaction (Checks-Effects-Interactions).
        s.released += amount;
        totalAllocated -= amount;

        emit Released(id, s.beneficiary, amount);
        token.safeTransfer(s.beneficiary, amount);
    }

    /// @notice Revokes a revocable schedule, returning unvested tokens to the owner.
    /// @dev Already vested tokens remain claimable by the beneficiary; future vesting stops.
    /// @param id Schedule ID.
    function revoke(uint256 id) external onlyOwner nonReentrant {
        Schedule storage s = _getSchedule(id);
        if (!s.revocable) revert ScheduleNotRevocable(id);
        if (s.revoked) revert ScheduleAlreadyRevoked(id);

        uint256 vested = _vested(s);
        uint256 unvested = s.total - vested;

        s.revoked = true;
        s.revokedAt = uint64(block.timestamp);
        if (unvested > 0) {
            totalAllocated -= unvested;
        }

        emit Revoked(id, unvested);
        if (unvested > 0) {
            token.safeTransfer(owner(), unvested);
        }
    }

    /// @notice Withdraws tokens in the vault that are not promised to any active schedule.
    /// @param to Recipient address for unallocated tokens.
    /// @return amount Token amount transferred.
    function withdrawUnallocated(address to) external onlyOwner nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();

        uint256 balance = token.balanceOf(address(this));
        amount = balance > totalAllocated ? balance - totalAllocated : 0;
        if (amount == 0) revert NothingToWithdraw();

        emit UnallocatedWithdrawn(to, amount);
        token.safeTransfer(to, amount);
    }

    /// @notice Returns all schedule IDs assigned to `beneficiary`.
    /// @param beneficiary Address to query.
    function schedulesOf(address beneficiary) external view returns (uint256[] memory) {
        return _schedulesOf[beneficiary];
    }

    function _getSchedule(uint256 id) internal view returns (Schedule storage s) {
        s = schedules[id];
        if (s.beneficiary == address(0)) revert ScheduleNotFound(id);
    }

    function _vested(Schedule storage s) internal view returns (uint256) {
        uint256 t = s.revoked ? uint256(s.revokedAt) : block.timestamp;
        uint256 start = uint256(s.start);
        uint256 cliffEnd = start + uint256(s.cliff);

        if (t < cliffEnd) {
            return 0;
        }

        uint256 vestingEnd = start + uint256(s.duration);
        if (t >= vestingEnd) {
            return s.total;
        }

        return (s.total * (t - start)) / uint256(s.duration);
    }
}

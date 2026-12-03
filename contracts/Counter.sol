// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

/// @title Counter
/// @notice Starter smart contract for learning state variables, events, and validation.
contract Counter {
  uint256 public x;

  event Increment(address indexed caller, uint256 by, uint256 newValue);

  function inc() public {
    x += 1;
    emit Increment(msg.sender, 1, x);
  }

  function incBy(uint256 by) public {
    require(by > 0, "incBy: increment must be positive");
    x += by;
    emit Increment(msg.sender, by, x);
  }
}

/// Interface representing `IFomo4D`.
/// This interface allows modification and retrieval of the contract balance.
#[starknet::interface]
pub trait IFomo4D<TContractState> {
    /// Update last winner.
    fn buy_key(ref self: TContractState, winner_commitment: felt252);

    /// Claim jackpot.
    fn claim_jackpot(ref self: TContractState, secret: felt252);

    /// Get last winner.
    fn get_last_buyer(self: @TContractState) -> felt252;
}

#[starknet::contract]
mod Fomo4D {
    use core::hash::HashStateTrait;
    use core::poseidon::PoseidonTrait;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address};

    const OWNER: ContractAddress =
        0x0291aec1c63ed1db6dd4521fe7287249dd0121e684fadd323446b5e745fc3f68;


    /// Events totals
    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        WinnerChange: WinnerChange,
    }

    #[derive(Drop, starknet::Event)]
    struct WinnerChange {
        #[key] // 加 #[key] 方便链上索引检索
        caller: ContractAddress,
        winner_commitment: felt252,
    }

    #[storage]
    struct Storage {
        last_buyer: felt252,
    }

    #[abi(embed_v0)]
    impl Fomo4DImpl of super::IFomo4D<ContractState> {
        fn buy_key(ref self: ContractState, winner_commitment: felt252) {
            assert(winner_commitment != 0, 'Winner Commitment is not 0');

            self.last_buyer.write(winner_commitment);
            self.emit(WinnerChange { caller: get_caller_address(), winner_commitment });
        }

        fn get_last_buyer(self: @ContractState) -> felt252 {
            self.last_buyer.read()
        }

        fn claim_jackpot(ref self: ContractState, secret: felt252) {
            let computed_hash = PoseidonTrait::new().update(secret).finalize();
            assert(computed_hash == self.last_buyer.read(), 'Wrong secret!');
            self.last_buyer.write(0);
        }
    }
}

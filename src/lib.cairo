#[starknet::interface]
pub trait IERC20<TContractState> {
    fn balance_of(self: @TContractState, account: starknet::ContractAddress) -> u256;
    fn transfer(
        ref self: TContractState, recipient: starknet::ContractAddress, amount: u256,
    ) -> bool;
    fn transfer_from(
        ref self: TContractState,
        sender: starknet::ContractAddress,
        recipient: starknet::ContractAddress,
        amount: u256,
    ) -> bool;
}
/// Interface representing `IFomo4D`.
/// This interface allows modification and retrieval of the contract balance.
#[starknet::interface]
pub trait IFomo4D<TContractState> {
    /// Update last winner.
    fn buy_key(ref self: TContractState, winner_commitment: felt252);

    /// Claim jackpot.
    fn claim_jackpot(
        ref self: TContractState, round_id: u64, player_address: felt252, salt: felt252,
    );

    /// Get last winner.
    fn get_last_buyer(self: @TContractState) -> felt252;

    /// Start next round game.
    fn start_next_round_game(ref self: TContractState);
}

#[starknet::contract]
mod Fomo4D {
    use core::hash::HashStateTrait;
    use core::poseidon::PoseidonTrait;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_block_number, get_caller_address, get_contract_address};
    use super::{IERC20Dispatcher, IERC20DispatcherTrait};


    const OWNER: ContractAddress =
        0x0291aec1c63ed1db6dd4521fe7287249dd0121e684fadd323446b5e745fc3f68
        .try_into()
        .unwrap();

    const StrkToken: ContractAddress =
        0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d
        .try_into()
        .unwrap();


    /// 1 STRK (18 decimals)
    const KEY_PRICE: u256 = 1_000_000_000_000_000_000;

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
        /// last_buyer == winner_commitment
        last_buyer: felt252,
        round_id: u64,
        end_block: u64,
        /// one block(2s), 900 * 2 = 30min
        default_game_blocks: u64,
        /// update laster_buy,add 30 * 2, in the last 30 block
        time_increment_blocks: u64,
        /// cost 10 for 1 key.
        strk_cost: u256,
    }

    #[constructor]
    fn constructor(ref self: ContractState) {
        self.round_id.write(1);
        self.default_game_blocks.write(900);
        self.time_increment_blocks.write(30);
        self.end_block.write(starknet::get_block_number() + 900);
        self.strk_cost.write(10 * KEY_PRICE)
    }


    #[abi(embed_v0)]
    impl Fomo4DImpl of super::IFomo4D<ContractState> {
        fn buy_key(ref self: ContractState, winner_commitment: felt252) {
            assert(winner_commitment != 0, 'Winner Commitment is not 0');

            let end_block = self.end_block.read();
            let now_block = get_block_number();
            assert(end_block > now_block, 'game over');

            // if last 30 blocks has a last_buy, end_block add 30 blocks
            if end_block - now_block < 30 {
                self.end_block.write(end_block + 30);
            }

            //  cost

            let token = IERC20Dispatcher { contract_address: StrkToken };
            let ok = token
                .transfer_from(get_caller_address(), get_contract_address(), self.strk_cost.read());
            assert(ok, 'STRK20 payment failed');

            self.last_buyer.write(winner_commitment);
            self.emit(WinnerChange { caller: get_caller_address(), winner_commitment });
        }

        fn get_last_buyer(self: @ContractState) -> felt252 {
            self.last_buyer.read()
        }

        fn start_next_round_game(ref self: ContractState) {
            let end_block = self.end_block.read();
            let now_block = get_block_number();
            assert(end_block <= now_block, 'game no over');
	    
            let saved = self.last_buyer.read();
            assert(saved == 0, 'bot unclaimed');

            self.round_id.write(self.round_id.read() + 1);
            self.end_block.write(now_block + self.default_game_blocks.read());
        }


        fn claim_jackpot(
            ref self: ContractState, round_id: u64, player_address: felt252, salt: felt252,
        ) {
            assert(get_block_number() >= self.end_block.read(), 'Round not ended');
            assert(round_id == self.round_id.read(), 'Wrong round');

            let saved = self.last_buyer.read();
            assert(saved != 0, 'Already claimed');

            let computed_hash = PoseidonTrait::new()
                .update(round_id.into())
                .update(player_address)
                .update(salt)
                .finalize();
            assert(computed_hash == self.last_buyer.read(), 'Wrong secret!');

            self.last_buyer.write(0);

            let recipient: ContractAddress = player_address.try_into().unwrap();
            let strk = IERC20Dispatcher { contract_address: StrkToken };
            let pot = strk.balance_of(get_contract_address());
            if pot > 0 {
                let sent = strk.transfer(recipient, pot);
                assert(sent, 'STRK transfer failed');
            }
        }
    }
}

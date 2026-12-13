#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_LIFETIME_THRESHOLD: u32 = INSTANCE_BUMP_AMOUNT - DAY_IN_LEDGERS;
const PERSISTENT_BUMP_AMOUNT: u32 = 90 * DAY_IN_LEDGERS;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = PERSISTENT_BUMP_AMOUNT - (7 * DAY_IN_LEDGERS);

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotRelayer = 3,
    NotOwner = 4,
    ContractPaused = 5,
    InsufficientLiquidity = 6,
    ZeroAmount = 7,
    FeeTooHigh = 8,
    AlreadyProcessed = 9,
    MathOverflow = 10,
    RelayerAlreadyAuthorized = 11,
    CannotRemoveLastRelayer = 12,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    Relayer,
    Owner,
    FeeBps,
    Paused,
    AccumulatedFees,
    TotalReleased,
    ReleaseCount,
    ProcessedRef(BytesN<32>),
    AuthorizedRelayer(Address),
    RelayerCount,
}

#[contractevent(topics = ["liq_add"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LiquidityAddedEvent {
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent(topics = ["released"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleasedEvent {
    #[topic]
    pub recipient: Address,
    pub payout: i128,
    pub fee: i128,
    pub source_ref: BytesN<32>,
}

#[contractevent(topics = ["relayer"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerUpdatedEvent {
    #[topic]
    pub owner: Address,
    pub new_relayer: Address,
}

#[contractevent(topics = ["rel_add"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerAddedEvent {
    #[topic]
    pub owner: Address,
    pub relayer: Address,
}

#[contractevent(topics = ["rel_rem"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerRemovedEvent {
    #[topic]
    pub owner: Address,
    pub relayer: Address,
}

#[contractevent(topics = ["fee_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeUpdatedEvent {
    #[topic]
    pub owner: Address,
    pub new_fee_bps: u32,
}

#[contractevent(topics = ["own_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerUpdatedEvent {
    #[topic]
    pub owner: Address,
    pub new_owner: Address,
}

#[contractevent(topics = ["withdraw"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawnEvent {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["paused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedEvent {
    #[topic]
    pub owner: Address,
}

#[contractevent(topics = ["unpaused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnpausedEvent {
    #[topic]
    pub owner: Address,
}

#[contract]
pub struct DestPool;

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

#[contractimpl]
impl DestPool {
    /// Initialize the destination liquidity pool.
    pub fn initialize(
        env: Env,
        token: Address,
        relayer: Address,
        owner: Address,
        fee_bps: u32,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Token) {
            return Err(Error::AlreadyInitialized);
        }
        if fee_bps > 10_000 {
            return Err(Error::FeeTooHigh);
        }

        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Relayer, &relayer);
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::FeeBps, &fee_bps);
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage().instance().set(&DataKey::AccumulatedFees, &0i128);
        env.storage().instance().set(&DataKey::TotalReleased, &0i128);
        env.storage().instance().set(&DataKey::ReleaseCount, &0u64);
        env.storage().instance().set(&DataKey::RelayerCount, &1u32);
        let relayer_key = DataKey::AuthorizedRelayer(relayer);
        env.storage().persistent().set(&relayer_key, &true);
        env.storage().persistent().extend_ttl(
            &relayer_key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
        extend_instance(&env);

        Ok(())
    }

    /// Liquidity provider deposits tokens into the destination pool.
    pub fn add_liquidity(env: Env, provider: Address, amount: i128) -> Result<i128, Error> {
        provider.require_auth();

        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }

        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        let client = token::Client::new(&env, &token);
        client.transfer(&provider, env.current_contract_address(), &amount);

        extend_instance(&env);

        let new_balance = client.balance(&env.current_contract_address());
        LiquidityAddedEvent {
            provider,
            amount,
            new_balance,
        }
        .publish(&env);

        Ok(new_balance)
    }

    /// Primary relayer calls release to pay out funds on destination chain to recipient minus fee.
    /// Enforces replay protection on `source_ref` so each cross-chain deposit settles at most once.
    pub fn release(
        env: Env,
        recipient: Address,
        amount: i128,
        source_ref: BytesN<32>,
    ) -> Result<i128, Error> {
        let relayer: Address = env
            .storage()
            .instance()
            .get(&DataKey::Relayer)
            .ok_or(Error::NotInitialized)?;
        Self::release_by_relayer(env, relayer, recipient, amount, source_ref)
    }

    /// Any owner-authorized relayer calls release_by_relayer to settle a cross-chain payment.
    /// Preserves relayer authorization, pause guard, and `ProcessedRef` replay protection.
    pub fn release_by_relayer(
        env: Env,
        relayer: Address,
        recipient: Address,
        amount: i128,
        source_ref: BytesN<32>,
    ) -> Result<i128, Error> {
        if !env.storage().instance().has(&DataKey::Token) {
            return Err(Error::NotInitialized);
        }
        if !Self::is_relayer(env.clone(), relayer.clone()) {
            return Err(Error::NotRelayer);
        }
        relayer.require_auth();
        env.storage().persistent().extend_ttl(
            &DataKey::AuthorizedRelayer(relayer),
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );

        let paused: bool = env
            .storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false);
        if paused {
            return Err(Error::ContractPaused);
        }

        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }

        let ref_key = DataKey::ProcessedRef(source_ref.clone());
        if env.storage().persistent().has(&ref_key) {
            return Err(Error::AlreadyProcessed);
        }

        let fee_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeBps)
            .unwrap_or(0);
        let fee = amount
            .checked_mul(fee_bps as i128)
            .ok_or(Error::MathOverflow)?
            / 10_000;
        let payout = amount.checked_sub(fee).ok_or(Error::MathOverflow)?;

        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        let client = token::Client::new(&env, &token);

        let contract_balance = client.balance(&env.current_contract_address());
        if contract_balance < payout {
            return Err(Error::InsufficientLiquidity);
        }

        // Mark source_ref processed before external transfer (CEI pattern)
        env.storage().persistent().set(&ref_key, &true);
        env.storage().persistent().extend_ttl(
            &ref_key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );

        let acc_fees: i128 = env
            .storage()
            .instance()
            .get(&DataKey::AccumulatedFees)
            .unwrap_or(0);
        let new_fees = acc_fees.checked_add(fee).ok_or(Error::MathOverflow)?;
        env.storage()
            .instance()
            .set(&DataKey::AccumulatedFees, &new_fees);

        let total_released: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalReleased)
            .unwrap_or(0);
        let new_total = total_released
            .checked_add(payout)
            .ok_or(Error::MathOverflow)?;
        env.storage()
            .instance()
            .set(&DataKey::TotalReleased, &new_total);

        let release_count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ReleaseCount)
            .unwrap_or(0);
        let new_count = release_count.checked_add(1).ok_or(Error::MathOverflow)?;
        env.storage()
            .instance()
            .set(&DataKey::ReleaseCount, &new_count);
        extend_instance(&env);

        // Payout to recipient
        client.transfer(&env.current_contract_address(), &recipient, &payout);

        // Emit Released event
        ReleasedEvent {
            recipient,
            payout,
            fee,
            source_ref,
        }
        .publish(&env);

        Ok(payout)
    }

    /// Owner updates the primary relayer address and ensures it is authorized.
    pub fn set_relayer(env: Env, new_relayer: Address) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        env.storage()
            .instance()
            .set(&DataKey::Relayer, &new_relayer);

        let key = DataKey::AuthorizedRelayer(new_relayer.clone());
        if !env.storage().persistent().has(&key) {
            let count: u32 = env
                .storage()
                .instance()
                .get(&DataKey::RelayerCount)
                .unwrap_or(0);
            let next_count = count.checked_add(1).ok_or(Error::MathOverflow)?;
            env.storage().persistent().set(&key, &true);
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_LIFETIME_THRESHOLD,
                PERSISTENT_BUMP_AMOUNT,
            );
            env.storage()
                .instance()
                .set(&DataKey::RelayerCount, &next_count);
        }

        extend_instance(&env);
        RelayerUpdatedEvent { owner, new_relayer }.publish(&env);
        Ok(())
    }

    /// Owner authorizes an additional relayer signer for multi-relayer resilience.
    pub fn add_relayer(env: Env, relayer: Address) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        let key = DataKey::AuthorizedRelayer(relayer.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::RelayerAlreadyAuthorized);
        }

        let count: u32 = env
            .storage()
            .instance()
            .get(&DataKey::RelayerCount)
            .unwrap_or(0);
        let next_count = count.checked_add(1).ok_or(Error::MathOverflow)?;

        env.storage().persistent().set(&key, &true);
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
        env.storage()
            .instance()
            .set(&DataKey::RelayerCount, &next_count);
        extend_instance(&env);

        RelayerAddedEvent { owner, relayer }.publish(&env);
        Ok(())
    }

    /// Owner revokes an authorized relayer signer (cannot remove the last remaining relayer).
    pub fn remove_relayer(env: Env, relayer: Address) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        let key = DataKey::AuthorizedRelayer(relayer.clone());
        if !env.storage().persistent().has(&key) {
            return Err(Error::NotRelayer);
        }

        let count: u32 = env
            .storage()
            .instance()
            .get(&DataKey::RelayerCount)
            .unwrap_or(0);
        if count <= 1 {
            return Err(Error::CannotRemoveLastRelayer);
        }

        env.storage().persistent().remove(&key);
        env.storage()
            .instance()
            .set(&DataKey::RelayerCount, &(count - 1));
        extend_instance(&env);

        RelayerRemovedEvent { owner, relayer }.publish(&env);
        Ok(())
    }

    /// Owner updates the protocol fee in basis points (0..=10000).
    pub fn set_fee_bps(env: Env, new_fee_bps: u32) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        if new_fee_bps > 10_000 {
            return Err(Error::FeeTooHigh);
        }

        env.storage()
            .instance()
            .set(&DataKey::FeeBps, &new_fee_bps);
        extend_instance(&env);
        FeeUpdatedEvent { owner, new_fee_bps }.publish(&env);
        Ok(())
    }

    /// Owner transfers ownership to a new address.
    pub fn transfer_ownership(env: Env, new_owner: Address) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        env.storage().instance().set(&DataKey::Owner, &new_owner);
        extend_instance(&env);
        OwnerUpdatedEvent { owner, new_owner }.publish(&env);
        Ok(())
    }

    /// Owner pauses the pool.
    pub fn pause(env: Env) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        env.storage().instance().set(&DataKey::Paused, &true);
        extend_instance(&env);
        PausedEvent { owner }.publish(&env);
        Ok(())
    }

    /// Owner unpauses the pool.
    pub fn unpause(env: Env) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        env.storage().instance().set(&DataKey::Paused, &false);
        extend_instance(&env);
        UnpausedEvent { owner }.publish(&env);
        Ok(())
    }

    /// Owner withdraws collected fees or reclaims pool liquidity.
    pub fn withdraw_fees(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        let owner: Address = env
            .storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)?;
        owner.require_auth();

        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }

        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        let client = token::Client::new(&env, &token);

        let contract_balance = client.balance(&env.current_contract_address());
        if contract_balance < amount {
            return Err(Error::InsufficientLiquidity);
        }

        let acc_fees: i128 = env
            .storage()
            .instance()
            .get(&DataKey::AccumulatedFees)
            .unwrap_or(0);
        let remaining_fees = if amount >= acc_fees {
            0
        } else {
            acc_fees - amount
        };
        env.storage()
            .instance()
            .set(&DataKey::AccumulatedFees, &remaining_fees);
        extend_instance(&env);

        client.transfer(&env.current_contract_address(), &to, &amount);
        WithdrawnEvent { to, amount }.publish(&env);
        Ok(())
    }

    pub fn is_processed(env: Env, source_ref: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::ProcessedRef(source_ref))
    }

    pub fn is_relayer(env: Env, addr: Address) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::AuthorizedRelayer(addr))
    }

    /// Preview net `(payout, fee)` for a given gross `amount` using the pool's current `fee_bps`.
    pub fn preview_release(env: Env, amount: i128) -> Result<(i128, i128), Error> {
        if amount <= 0 {
            return Err(Error::ZeroAmount);
        }
        let fee_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeBps)
            .ok_or(Error::NotInitialized)?;
        let fee = amount
            .checked_mul(fee_bps as i128)
            .ok_or(Error::MathOverflow)?
            / 10_000;
        let payout = amount.checked_sub(fee).ok_or(Error::MathOverflow)?;
        Ok((payout, fee))
    }

    pub fn get_relayer_count(env: Env) -> Result<u32, Error> {
        env.storage()
            .instance()
            .get(&DataKey::RelayerCount)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_balance(env: Env) -> Result<i128, Error> {
        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;
        let client = token::Client::new(&env, &token);
        Ok(client.balance(&env.current_contract_address()))
    }

    pub fn get_accumulated_fees(env: Env) -> Result<i128, Error> {
        env.storage()
            .instance()
            .get(&DataKey::AccumulatedFees)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_total_released(env: Env) -> Result<i128, Error> {
        env.storage()
            .instance()
            .get(&DataKey::TotalReleased)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_release_count(env: Env) -> Result<u64, Error> {
        env.storage()
            .instance()
            .get(&DataKey::ReleaseCount)
            .ok_or(Error::NotInitialized)
    }

    pub fn is_paused(env: Env) -> Result<bool, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_fee_bps(env: Env) -> Result<u32, Error> {
        env.storage()
            .instance()
            .get(&DataKey::FeeBps)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_relayer(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Relayer)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_owner(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_token(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, testutils::Events as _, BytesN, Env};

    fn setup_pool(
        env: &Env,
        fee_bps: u32,
    ) -> (
        DestPoolClient<'_>,
        Address,
        token::Client<'_>,
        token::StellarAssetClient<'_>,
        Address,
        Address,
    ) {
        let contract_id = env.register(DestPool, ());
        let client = DestPoolClient::new(env, &contract_id);

        let admin = Address::generate(env);
        let token_contract = env.register_stellar_asset_contract_v2(admin);
        let token_client = token::Client::new(env, &token_contract.address());
        let token_admin = token::StellarAssetClient::new(env, &token_contract.address());

        let relayer = Address::generate(env);
        let owner = Address::generate(env);

        client.initialize(&token_contract.address(), &relayer, &owner, &fee_bps);
        (client, contract_id, token_client, token_admin, relayer, owner)
    }

    #[test]
    fn test_initialize_and_release() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, token_client, token_admin, _relayer, _owner) =
            setup_pool(&env, 50);
        let recipient = Address::generate(&env);

        token_admin.mint(&contract_id, &10_000);

        assert_eq!(client.get_balance(), 10_000);
        assert!(!client.is_paused());
        assert_eq!(client.get_fee_bps(), 50);
        assert_eq!(client.get_accumulated_fees(), 0);
        assert_eq!(client.get_total_released(), 0);
        assert_eq!(client.get_release_count(), 0);

        let source_ref = BytesN::from_array(&env, &[1u8; 32]);
        assert!(!client.is_processed(&source_ref));

        let payout = client.release(&recipient, &1_000, &source_ref);

        assert_eq!(payout, 995);
        assert_eq!(token_client.balance(&recipient), 995);
        assert_eq!(client.get_balance(), 9_005);
        assert_eq!(client.get_accumulated_fees(), 5);
        assert_eq!(client.get_total_released(), 995);
        assert_eq!(client.get_release_count(), 1);
        assert!(client.is_processed(&source_ref));
    }

    #[test]
    fn test_replay_protection_blocks_duplicate_source_ref() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, _token_client, token_admin, _relayer, _owner) =
            setup_pool(&env, 50);
        let recipient = Address::generate(&env);
        token_admin.mint(&contract_id, &10_000);

        let source_ref = BytesN::from_array(&env, &[7u8; 32]);
        let payout = client.release(&recipient, &1_000, &source_ref);
        assert_eq!(payout, 995);

        let replay = client.try_release(&recipient, &1_000, &source_ref);
        assert_eq!(replay, Err(Ok(Error::AlreadyProcessed)));
    }

    #[test]
    fn test_pause_blocks_release() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, _token_client, token_admin, _relayer, _owner) =
            setup_pool(&env, 50);
        let recipient = Address::generate(&env);
        token_admin.mint(&contract_id, &10_000);

        client.pause();
        assert!(client.is_paused());

        let source_ref = BytesN::from_array(&env, &[2u8; 32]);
        let res = client.try_release(&recipient, &1_000, &source_ref);
        assert_eq!(res, Err(Ok(Error::ContractPaused)));

        client.unpause();
        assert!(!client.is_paused());
        let payout = client.release(&recipient, &1_000, &source_ref);
        assert_eq!(payout, 995);
    }

    #[test]
    fn test_add_liquidity_and_insufficient_liquidity() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token_client, token_admin, _relayer, _owner) =
            setup_pool(&env, 50);
        let lp = Address::generate(&env);
        let recipient = Address::generate(&env);

        token_admin.mint(&lp, &2_000);
        let new_bal = client.add_liquidity(&lp, &1_500);
        assert_eq!(new_bal, 1_500);
        assert_eq!(token_client.balance(&lp), 500);

        let source_ref = BytesN::from_array(&env, &[3u8; 32]);
        let too_much = client.try_release(&recipient, &5_000, &source_ref);
        assert_eq!(too_much, Err(Ok(Error::InsufficientLiquidity)));
        assert!(!client.is_processed(&source_ref));
    }

    #[test]
    fn test_set_fee_bps_relayer_and_ownership() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, _token_client, _token_admin, _relayer, _owner) =
            setup_pool(&env, 50);

        client.set_fee_bps(&100);
        assert_eq!(client.get_fee_bps(), 100);
        assert_eq!(client.try_set_fee_bps(&10_001), Err(Ok(Error::FeeTooHigh)));

        let next_relayer = Address::generate(&env);
        client.set_relayer(&next_relayer);
        assert_eq!(client.get_relayer(), next_relayer);

        let next_owner = Address::generate(&env);
        client.transfer_ownership(&next_owner);
        assert_eq!(client.get_owner(), next_owner);
    }

    #[test]
    fn test_withdraw_fees_and_validation() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, token_client, token_admin, _relayer, owner) =
            setup_pool(&env, 50);
        let recipient = Address::generate(&env);

        token_admin.mint(&contract_id, &5_000);
        let source_ref = BytesN::from_array(&env, &[9u8; 32]);
        client.release(&recipient, &2_000, &source_ref);
        assert_eq!(client.get_accumulated_fees(), 10);

        client.withdraw_fees(&owner, &1_000);
        assert_eq!(token_client.balance(&owner), 1_000);
        assert_eq!(client.get_balance(), 2_010);
        assert_eq!(client.get_accumulated_fees(), 0);

        assert_eq!(
            client.try_withdraw_fees(&owner, &0),
            Err(Ok(Error::ZeroAmount))
        );
        assert_eq!(
            client.try_release(&recipient, &0, &BytesN::from_array(&env, &[10u8; 32])),
            Err(Ok(Error::ZeroAmount))
        );
    }

    #[test]
    fn test_contract_events_emitted() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, _token_client, token_admin, _relayer, owner) =
            setup_pool(&env, 50);
        let lp = Address::generate(&env);
        let recipient = Address::generate(&env);
        token_admin.mint(&lp, &5_000);

        client.add_liquidity(&lp, &3_000);
        let liq_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(liq_events.events().len(), 1);

        let source_ref = BytesN::from_array(&env, &[42u8; 32]);
        client.release(&recipient, &1_000, &source_ref);
        let release_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(release_events.events().len(), 1);

        client.set_fee_bps(&75);
        let fee_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(fee_events.events().len(), 1);

        client.withdraw_fees(&owner, &5);
        let withdraw_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(withdraw_events.events().len(), 1);

        client.pause();
        let pause_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(pause_events.events().len(), 1);

        client.unpause();
        let unpause_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(unpause_events.events().len(), 1);
    }

    #[test]
    fn test_multi_relayer_authorization_and_revocation() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, token_client, token_admin, primary_relayer, _owner) =
            setup_pool(&env, 50);
        let secondary_relayer = Address::generate(&env);
        let stranger = Address::generate(&env);
        let recipient = Address::generate(&env);

        token_admin.mint(&contract_id, &10_000);

        // Primary relayer is authorized on initialize
        assert!(client.is_relayer(&primary_relayer));
        assert!(!client.is_relayer(&secondary_relayer));
        assert_eq!(client.get_relayer_count(), 1);

        // Cannot remove the last remaining relayer
        assert_eq!(
            client.try_remove_relayer(&primary_relayer),
            Err(Ok(Error::CannotRemoveLastRelayer))
        );

        // Unauthorized caller cannot release
        let ref1 = BytesN::from_array(&env, &[11u8; 32]);
        assert_eq!(
            client.try_release_by_relayer(&stranger, &recipient, &1_000, &ref1),
            Err(Ok(Error::NotRelayer))
        );

        // Owner adds secondary relayer
        client.add_relayer(&secondary_relayer);
        assert!(client.is_relayer(&secondary_relayer));
        assert_eq!(client.get_relayer_count(), 2);

        // Adding duplicate relayer fails
        assert_eq!(
            client.try_add_relayer(&secondary_relayer),
            Err(Ok(Error::RelayerAlreadyAuthorized))
        );

        // Secondary relayer can settle a payment
        let payout = client.release_by_relayer(&secondary_relayer, &recipient, &1_000, &ref1);
        assert_eq!(payout, 995);
        assert_eq!(token_client.balance(&recipient), 995);
        assert!(client.is_processed(&ref1));

        // Cross-relayer replay protection: primary cannot replay ref1
        assert_eq!(
            client.try_release_by_relayer(&primary_relayer, &recipient, &1_000, &ref1),
            Err(Ok(Error::AlreadyProcessed))
        );

        // Revoking secondary relayer blocks subsequent releases
        client.remove_relayer(&secondary_relayer);
        assert!(!client.is_relayer(&secondary_relayer));
        assert_eq!(client.get_relayer_count(), 1);

        let ref2 = BytesN::from_array(&env, &[12u8; 32]);
        assert_eq!(
            client.try_release_by_relayer(&secondary_relayer, &recipient, &1_000, &ref2),
            Err(Ok(Error::NotRelayer))
        );

        // Removing a non-relayer fails with NotRelayer
        assert_eq!(
            client.try_remove_relayer(&stranger),
            Err(Ok(Error::NotRelayer))
        );
    }

    #[test]
    fn test_preview_release_fee_calculations() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, _token_client, _token_admin, _relayer, _owner) =
            setup_pool(&env, 50);

        assert_eq!(client.preview_release(&10_000), (9_950, 50));
        assert_eq!(
            client.try_preview_release(&0),
            Err(Ok(Error::ZeroAmount))
        );

        client.set_fee_bps(&0);
        assert_eq!(client.preview_release(&10_000), (10_000, 0));

        client.set_fee_bps(&10_000);
        assert_eq!(client.preview_release(&10_000), (0, 10_000));
    }

    #[test]
    fn test_init_fee_cap_and_zero_liquidity_guards() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(DestPool, ());
        let client = DestPoolClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        let relayer = Address::generate(&env);
        let owner = Address::generate(&env);
        let lp = Address::generate(&env);

        // Initialize with fee_bps > 10_000 must fail
        assert_eq!(
            client.try_initialize(&token.address(), &relayer, &owner, &10_001),
            Err(Ok(Error::FeeTooHigh))
        );

        // Valid initialize succeeds, second initialize fails with AlreadyInitialized
        client.initialize(&token.address(), &relayer, &owner, &50);
        assert_eq!(
            client.try_initialize(&token.address(), &relayer, &owner, &50),
            Err(Ok(Error::AlreadyInitialized))
        );

        // Zero-amount add_liquidity must fail with ZeroAmount
        assert_eq!(
            client.try_add_liquidity(&lp, &0),
            Err(Ok(Error::ZeroAmount))
        );
    }
}

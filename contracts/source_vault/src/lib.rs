#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, String,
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
    ZeroAmount = 4,
    InvalidRecipient = 5,
    ContractPaused = 6,
    NotOwner = 7,
    InsufficientBalance = 8,
    InvalidChainId = 9,
    PaymentNotFound = 10,
    MathOverflow = 11,
    RelayerAlreadyAuthorized = 12,
    CannotRemoveLastRelayer = 13,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentRecord {
    pub payer: Address,
    pub recipient: String,
    pub amount: i128,
    pub dest_chain_id: u64,
    pub nonce: u64,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    Relayer,
    Owner,
    Nonce,
    Paused,
    TotalDeposited,
    Payment(u64),
    AuthorizedRelayer(Address),
    RelayerCount,
}

#[contractevent(topics = ["pay_req"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentRequestedEvent {
    #[topic]
    pub payer: Address,
    pub recipient: String,
    pub amount: i128,
    pub dest_chain_id: u64,
    pub nonce: u64,
}

#[contractevent(topics = ["swept"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SweptEvent {
    #[topic]
    pub to: Address,
    pub amount: i128,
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

#[contractevent(topics = ["own_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerUpdatedEvent {
    #[topic]
    pub owner: Address,
    pub new_owner: Address,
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
pub struct SourceVault;

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

#[contractimpl]
impl SourceVault {
    /// Initialize the vault with token address and relayer address (owner defaults to relayer).
    pub fn initialize(env: Env, token: Address, relayer: Address) -> Result<(), Error> {
        Self::initialize_with_owner(env, token, relayer.clone(), relayer)
    }

    /// Initialize the vault with distinct token, relayer, and owner addresses.
    pub fn initialize_with_owner(
        env: Env,
        token: Address,
        relayer: Address,
        owner: Address,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Token) {
            return Err(Error::AlreadyInitialized);
        }

        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Relayer, &relayer);
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Nonce, &0u64);
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposited, &0i128);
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

    /// Deposit tokens on source chain to request cross-chain payout.
    pub fn deposit(
        env: Env,
        payer: Address,
        recipient: String,
        amount: i128,
        dest_chain_id: u64,
    ) -> Result<u64, Error> {
        payer.require_auth();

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
        if recipient.is_empty() {
            return Err(Error::InvalidRecipient);
        }
        if dest_chain_id == 0 {
            return Err(Error::InvalidChainId);
        }

        let token: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)?;

        let current_nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::Nonce)
            .unwrap_or(0);
        let next_nonce = current_nonce.checked_add(1).ok_or(Error::MathOverflow)?;

        let total_deposited: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0);
        let next_total = total_deposited
            .checked_add(amount)
            .ok_or(Error::MathOverflow)?;

        // Transfer tokens from payer to this vault contract
        let client = token::Client::new(&env, &token);
        client.transfer(&payer, env.current_contract_address(), &amount);

        let record = PaymentRecord {
            payer: payer.clone(),
            recipient: recipient.clone(),
            amount,
            dest_chain_id,
            nonce: current_nonce,
            timestamp: env.ledger().timestamp(),
        };
        let payment_key = DataKey::Payment(current_nonce);
        env.storage().persistent().set(&payment_key, &record);
        env.storage().persistent().extend_ttl(
            &payment_key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );

        env.storage().instance().set(&DataKey::Nonce, &next_nonce);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposited, &next_total);
        extend_instance(&env);

        // Emit PaymentRequested event
        PaymentRequestedEvent {
            payer,
            recipient,
            amount,
            dest_chain_id,
            nonce: current_nonce,
        }
        .publish(&env);

        Ok(current_nonce)
    }

    /// Owner sweeps escrowed funds for cross-chain relayer rebalancing.
    pub fn sweep(env: Env, to: Address, amount: i128) -> Result<(), Error> {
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

        let balance = client.balance(&env.current_contract_address());
        if balance < amount {
            return Err(Error::InsufficientBalance);
        }

        extend_instance(&env);
        client.transfer(&env.current_contract_address(), &to, &amount);
        SweptEvent { to, amount }.publish(&env);
        Ok(())
    }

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

    /// Owner authorizes an additional relayer address for multi-relayer resilience.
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

    /// Owner revokes an authorized relayer address (cannot remove the last remaining relayer).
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

    pub fn get_payment(env: Env, nonce: u64) -> Result<PaymentRecord, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Payment(nonce))
            .ok_or(Error::PaymentNotFound)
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

    pub fn get_total_deposited(env: Env) -> Result<i128, Error> {
        env.storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .ok_or(Error::NotInitialized)
    }

    pub fn is_paused(env: Env) -> Result<bool, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_token(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_relayer(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Relayer)
            .ok_or(Error::NotInitialized)
    }

    pub fn is_relayer(env: Env, addr: Address) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::AuthorizedRelayer(addr))
    }

    pub fn get_relayer_count(env: Env) -> Result<u32, Error> {
        env.storage()
            .instance()
            .get(&DataKey::RelayerCount)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_owner(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)
    }

    pub fn get_nonce(env: Env) -> Result<u64, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Nonce)
            .ok_or(Error::NotInitialized)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, testutils::Events as _, Env, String};

    fn setup_vault(
        env: &Env,
    ) -> (
        SourceVaultClient<'_>,
        Address,
        token::Client<'_>,
        token::StellarAssetClient<'_>,
        Address,
        Address,
    ) {
        let contract_id = env.register(SourceVault, ());
        let client = SourceVaultClient::new(env, &contract_id);

        let admin = Address::generate(env);
        let token_contract = env.register_stellar_asset_contract_v2(admin);
        let token_client = token::Client::new(env, &token_contract.address());
        let token_admin = token::StellarAssetClient::new(env, &token_contract.address());

        let relayer = Address::generate(env);
        let owner = Address::generate(env);

        client.initialize_with_owner(&token_contract.address(), &relayer, &owner);
        (client, contract_id, token_client, token_admin, relayer, owner)
    }

    #[test]
    fn test_initialize_and_deposit() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, token_client, token_admin, relayer, owner) = setup_vault(&env);
        let payer = Address::generate(&env);

        token_admin.mint(&payer, &1_000);

        assert_eq!(client.get_relayer(), relayer);
        assert_eq!(client.get_owner(), owner);
        assert_eq!(client.get_nonce(), 0);
        assert!(!client.is_paused());

        let recipient = String::from_str(&env, "0xRecipientAddress");
        let nonce = client.deposit(&payer, &recipient, &500, &137);

        assert_eq!(nonce, 0);
        assert_eq!(client.get_nonce(), 1);
        assert_eq!(client.get_total_deposited(), 500);
        assert_eq!(client.get_balance(), 500);
        assert_eq!(token_client.balance(&payer), 500);
        assert_eq!(token_client.balance(&contract_id), 500);

        let record = client.get_payment(&0);
        assert_eq!(record.payer, payer);
        assert_eq!(record.recipient, recipient);
        assert_eq!(record.amount, 500);
        assert_eq!(record.dest_chain_id, 137);
        assert_eq!(record.nonce, 0);
    }

    #[test]
    fn test_pause_blocks_deposit() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, _token_client, token_admin, _relayer, _owner) =
            setup_vault(&env);
        let payer = Address::generate(&env);
        token_admin.mint(&payer, &1_000);

        client.pause();
        assert!(client.is_paused());

        let recipient = String::from_str(&env, "0xRecipient");
        assert_eq!(
            client.try_deposit(&payer, &recipient, &200, &84532),
            Err(Ok(Error::ContractPaused))
        );

        client.unpause();
        assert!(!client.is_paused());
        assert_eq!(client.deposit(&payer, &recipient, &200, &84532), 0);
    }

    #[test]
    fn test_sweep_and_insufficient_balance() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, token_client, token_admin, _relayer, _owner) =
            setup_vault(&env);
        let payer = Address::generate(&env);
        let treasury = Address::generate(&env);
        token_admin.mint(&payer, &1_000);

        let recipient = String::from_str(&env, "0xRecipient");
        client.deposit(&payer, &recipient, &600, &133);

        assert_eq!(
            client.try_sweep(&treasury, &700),
            Err(Ok(Error::InsufficientBalance))
        );

        client.sweep(&treasury, &400);
        assert_eq!(token_client.balance(&treasury), 400);
        assert_eq!(client.get_balance(), 200);
    }

    #[test]
    fn test_validation_and_governance() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, _token_client, token_admin, _relayer, _owner) =
            setup_vault(&env);
        let payer = Address::generate(&env);
        token_admin.mint(&payer, &1_000);

        let recipient = String::from_str(&env, "0xRecipient");
        let empty = String::from_str(&env, "");

        assert_eq!(
            client.try_deposit(&payer, &recipient, &0, &137),
            Err(Ok(Error::ZeroAmount))
        );
        assert_eq!(
            client.try_deposit(&payer, &empty, &100, &137),
            Err(Ok(Error::InvalidRecipient))
        );
        assert_eq!(
            client.try_deposit(&payer, &recipient, &100, &0),
            Err(Ok(Error::InvalidChainId))
        );
        assert_eq!(client.try_get_payment(&99), Err(Ok(Error::PaymentNotFound)));

        let new_relayer = Address::generate(&env);
        client.set_relayer(&new_relayer);
        assert_eq!(client.get_relayer(), new_relayer);

        let new_owner = Address::generate(&env);
        client.transfer_ownership(&new_owner);
        assert_eq!(client.get_owner(), new_owner);
    }

    #[test]
    fn test_contract_events_emitted() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, contract_id, _token_client, token_admin, _relayer, _owner) = setup_vault(&env);
        let payer = Address::generate(&env);
        let treasury = Address::generate(&env);
        token_admin.mint(&payer, &1_000);

        let recipient = String::from_str(&env, "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
        client.deposit(&payer, &recipient, &500, &1001);
        let deposit_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(deposit_events.events().len(), 1);

        client.sweep(&treasury, &200);
        let sweep_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(sweep_events.events().len(), 1);

        let next_relayer = Address::generate(&env);
        client.set_relayer(&next_relayer);
        let relayer_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(relayer_events.events().len(), 1);

        let next_owner = Address::generate(&env);
        client.transfer_ownership(&next_owner);
        let owner_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(owner_events.events().len(), 1);

        client.pause();
        let pause_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(pause_events.events().len(), 1);

        client.unpause();
        let unpause_events = env.events().all().filter_by_contract(&contract_id);
        assert_eq!(unpause_events.events().len(), 1);
    }

    #[test]
    fn test_reinit_and_zero_sweep_guards() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(SourceVault, ());
        let client = SourceVaultClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        let relayer = Address::generate(&env);
        let treasury = Address::generate(&env);

        // Legacy initialize sets owner == relayer
        client.initialize(&token.address(), &relayer);
        assert_eq!(client.get_owner(), relayer);
        assert_eq!(client.get_relayer(), relayer);

        // Second initialize must fail with AlreadyInitialized
        assert_eq!(
            client.try_initialize(&token.address(), &relayer),
            Err(Ok(Error::AlreadyInitialized))
        );

        // Zero-amount sweep must fail with ZeroAmount
        assert_eq!(
            client.try_sweep(&treasury, &0),
            Err(Ok(Error::ZeroAmount))
        );
    }

    #[test]
    fn test_multi_relayer_governance() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _contract_id, _token_client, _token_admin, primary_relayer, _owner) =
            setup_vault(&env);
        let backup_relayer = Address::generate(&env);
        let stranger = Address::generate(&env);

        assert!(client.is_relayer(&primary_relayer));
        assert!(!client.is_relayer(&backup_relayer));
        assert_eq!(client.get_relayer_count(), 1);

        assert_eq!(
            client.try_remove_relayer(&primary_relayer),
            Err(Ok(Error::CannotRemoveLastRelayer))
        );

        client.add_relayer(&backup_relayer);
        assert!(client.is_relayer(&backup_relayer));
        assert_eq!(client.get_relayer_count(), 2);

        assert_eq!(
            client.try_add_relayer(&backup_relayer),
            Err(Ok(Error::RelayerAlreadyAuthorized))
        );

        client.remove_relayer(&backup_relayer);
        assert!(!client.is_relayer(&backup_relayer));
        assert_eq!(client.get_relayer_count(), 1);

        assert_eq!(
            client.try_remove_relayer(&stranger),
            Err(Ok(Error::NotRelayer))
        );
    }
}

#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger},
    Address, Env,
};

fn create_token_contract<'a>(env: &Env, admin: &Address) -> token::Client<'a> {
    let token_contract = env.register_stellar_asset_contract_v2(admin.clone());
    token::Client::new(env, &token_contract.address())
}

#[test]
fn test_create_and_multi_claim_with_dust_conservation() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);
    let user3 = Address::generate(&env);

    let token = create_token_contract(&env, &admin);
    let token_admin = token::StellarAssetClient::new(&env, &token.address);
    token_admin.mint(&creator, &1000);

    let contract_id = env.register(EnvelopeDrop, ());
    let client = EnvelopeDropClient::new(&env, &contract_id);

    // 1000 / 3 = 333 each; last claim gets 334 (dust conserved).
    let drop_id = client.create(&creator, &token.address, &1000, &3, &3600);
    assert!(!env.events().all().is_empty());
    assert_eq!(token.balance(&contract_id), 1000);

    let s1 = client.claim(&drop_id, &user1);
    let s2 = client.claim(&drop_id, &user2);
    let s3 = client.claim(&drop_id, &user3);

    assert_eq!(s1, 333);
    assert_eq!(s2, 333);
    assert_eq!(s3, 334);
    assert_eq!(s1 + s2 + s3, 1000);
    assert!(client.has_claimed(&drop_id, &user1));
    assert!(client.has_claimed(&drop_id, &user3));
    assert_eq!(token.balance(&contract_id), 0);

    let state = client.get(&drop_id);
    assert_eq!(state.claimed_count, 3);
    assert_eq!(state.remaining_amount, 0);

    let user4 = Address::generate(&env);
    assert_eq!(
        client.try_claim(&drop_id, &user4),
        Err(Ok(Error::AllClaimed))
    );
}

#[test]
fn test_validation_errors() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let token = create_token_contract(&env, &admin);
    let contract_id = env.register(EnvelopeDrop, ());
    let client = EnvelopeDropClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create(&creator, &token.address, &0, &2, &100),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_create(&creator, &token.address, &100, &0, &100),
        Err(Ok(Error::InvalidClaims))
    );
    assert_eq!(
        client.try_create(&creator, &token.address, &100, &2, &0),
        Err(Ok(Error::InvalidDuration))
    );
    assert_eq!(
        client.try_create(&creator, &token.address, &1, &5, &100),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(client.try_get(&99), Err(Ok(Error::EnvelopeNotFound)));
}

#[test]
fn test_cannot_claim_twice() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let user = Address::generate(&env);

    let token = create_token_contract(&env, &admin);
    let token_admin = token::StellarAssetClient::new(&env, &token.address);
    token_admin.mint(&creator, &500);

    let contract_id = env.register(EnvelopeDrop, ());
    let client = EnvelopeDropClient::new(&env, &contract_id);

    let drop_id = client.create(&creator, &token.address, &200, &2, &3600);
    client.claim(&drop_id, &user);
    assert_eq!(
        client.try_claim(&drop_id, &user),
        Err(Ok(Error::AlreadyClaimed))
    );
}

#[test]
fn test_reclaim_after_expiry_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let user1 = Address::generate(&env);
    let user2 = Address::generate(&env);

    let token = create_token_contract(&env, &admin);
    let token_admin = token::StellarAssetClient::new(&env, &token.address);
    token_admin.mint(&creator, &500);

    let contract_id = env.register(EnvelopeDrop, ());
    let client = EnvelopeDropClient::new(&env, &contract_id);

    let drop_id = client.create(&creator, &token.address, &300, &3, &1000);
    client.claim(&drop_id, &user1);

    // At exact deadline: still claimable, not reclaimable
    env.ledger().set_timestamp(1100);
    assert_eq!(client.try_reclaim(&drop_id), Err(Ok(Error::NotExpired)));

    // Past deadline: claim rejected, reclaim succeeds
    env.ledger().set_timestamp(1101);
    assert_eq!(
        client.try_claim(&drop_id, &user2),
        Err(Ok(Error::EnvelopeExpired))
    );

    let balance_before = token.balance(&creator);
    let reclaimed = client.reclaim(&drop_id);
    assert_eq!(reclaimed, 200);
    assert_eq!(token.balance(&creator), balance_before + 200);
    assert_eq!(token.balance(&contract_id), 0);

    assert_eq!(
        client.try_reclaim(&drop_id),
        Err(Ok(Error::NothingToReclaim))
    );
}

#[test]
#[should_panic]
fn test_create_requires_creator_auth() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let token = create_token_contract(&env, &admin);
    let contract_id = env.register(EnvelopeDrop, ());
    let client = EnvelopeDropClient::new(&env, &contract_id);

    client.create(&creator, &token.address, &300, &3, &1000);
}

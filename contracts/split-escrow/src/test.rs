#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger},
    token, Address, Env,
};

fn create_token<'a>(env: &Env, admin: &Address) -> token::Client<'a> {
    let token_contract = env.register_stellar_asset_contract_v2(admin.clone());
    token::Client::new(env, &token_contract.address())
}

#[test]
fn test_create_and_get_split() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);

    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);

    let deadline = 1000u64;
    let goal = 100_000_000i128; // 10 USDC (7 decimals)
    let share = 20_000_000i128; // 2 USDC

    let split_id = client.create(&organizer, &token.address, &goal, &share, &deadline);
    assert_eq!(split_id, 1);
    assert!(!env.events().all().is_empty());

    let split = client.get(&split_id);
    assert_eq!(split.organizer, organizer);
    assert_eq!(split.token, token.address);
    assert_eq!(split.goal, goal);
    assert_eq!(split.share, share);
    assert_eq!(split.deadline, deadline);
    assert_eq!(split.total, 0);
    assert!(!split.released);
    assert!(!client.has_paid(&split_id, &organizer));
}

#[test]
fn test_create_rejects_invalid_amounts_and_deadline() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(500);

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);
    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);

    assert_eq!(
        client.try_create(&organizer, &token.address, &0, &10, &1000),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_create(&organizer, &token.address, &100, &0, &1000),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        client.try_create(&organizer, &token.address, &100, &10, &500),
        Err(Ok(Error::InvalidDeadline))
    );
    assert_eq!(
        client.try_create(&organizer, &token.address, &100, &10, &499),
        Err(Ok(Error::InvalidDeadline))
    );
}

#[test]
fn test_contribute_and_release_when_goal_met() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);

    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);
    let token_sac = token::StellarAssetClient::new(&env, &token.address);

    let participant_1 = Address::generate(&env);
    let participant_2 = Address::generate(&env);

    let goal = 40_000_000i128; // 4 USDC
    let share = 20_000_000i128; // 2 USDC
    let deadline = 2000u64;

    token_sac.mint(&participant_1, &share);
    token_sac.mint(&participant_2, &share);

    let split_id = client.create(&organizer, &token.address, &goal, &share, &deadline);

    client.contribute(&split_id, &participant_1);
    assert!(client.has_paid(&split_id, &participant_1));
    assert!(!client.has_paid(&split_id, &participant_2));
    assert_eq!(client.get(&split_id).total, share);
    assert_eq!(token.balance(&contract_id), share);

    // Goal not yet met -> cannot release
    assert_eq!(client.try_release(&split_id), Err(Ok(Error::GoalNotMet)));

    client.contribute(&split_id, &participant_2);
    assert!(client.has_paid(&split_id, &participant_2));
    assert_eq!(client.get(&split_id).total, goal);
    assert_eq!(token.balance(&contract_id), goal);

    client.release(&split_id);
    assert!(client.get(&split_id).released);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&organizer), goal);

    // Cannot release twice
    assert_eq!(client.try_release(&split_id), Err(Ok(Error::GoalNotMet)));
}

#[test]
fn test_refund_deadline_boundary_and_conservation() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);

    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);
    let token_sac = token::StellarAssetClient::new(&env, &token.address);

    let participant = Address::generate(&env);
    let goal = 100_000_000i128;
    let share = 25_000_000i128;
    let deadline = 1000u64;

    token_sac.mint(&participant, &share);

    let split_id = client.create(&organizer, &token.address, &goal, &share, &deadline);
    client.contribute(&split_id, &participant);
    assert!(client.has_paid(&split_id, &participant));

    // Before deadline: refund rejected
    env.ledger().set_timestamp(deadline - 1);
    assert_eq!(
        client.try_refund(&split_id, &participant),
        Err(Ok(Error::NotRefundable))
    );

    // At exact deadline: contribute closed, refund allowed
    env.ledger().set_timestamp(deadline);
    let late_user = Address::generate(&env);
    token_sac.mint(&late_user, &share);
    assert_eq!(
        client.try_contribute(&split_id, &late_user),
        Err(Ok(Error::SplitClosed))
    );

    client.refund(&split_id, &participant);
    assert!(!client.has_paid(&split_id, &participant));
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&participant), share);

    // Second refund fails
    assert_eq!(
        client.try_refund(&split_id, &participant),
        Err(Ok(Error::NothingToRefund))
    );
}

#[test]
fn test_cannot_contribute_twice() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);

    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);
    let token_sac = token::StellarAssetClient::new(&env, &token.address);

    let participant = Address::generate(&env);
    let share = 20_000_000i128;
    token_sac.mint(&participant, &(share * 2));

    let split_id = client.create(&organizer, &token.address, &100_000_000, &share, &1000);
    client.contribute(&split_id, &participant);
    assert_eq!(
        client.try_contribute(&split_id, &participant),
        Err(Ok(Error::AlreadyPaid))
    );
}

#[test]
fn test_not_found_errors() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);
    let user = Address::generate(&env);

    assert_eq!(client.try_get(&99), Err(Ok(Error::SplitNotFound)));
    assert_eq!(client.try_release(&99), Err(Ok(Error::SplitNotFound)));
    assert_eq!(client.try_refund(&99, &user), Err(Ok(Error::SplitNotFound)));
    assert!(!client.has_paid(&99, &user));
}

#[test]
#[should_panic]
fn test_create_requires_organizer_auth() {
    let env = Env::default();
    let contract_id = env.register(SplitEscrow, ());
    let client = SplitEscrowClient::new(&env, &contract_id);
    let organizer = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = create_token(&env, &token_admin);

    client.create(&organizer, &token.address, &100, &10, &1000);
}

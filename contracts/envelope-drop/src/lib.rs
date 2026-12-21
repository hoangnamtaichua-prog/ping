#![no_std]
//! Ping Envelope Drop: Red Envelope multi-claim smart contract on Soroban.
//! Sender deposits a total amount (USDC / XLM) divided among N claims.
//! First N users claim a share (last claim receives any rounding dust).
//! After expiry, remaining unclaimed funds can be reclaimed by the creator.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
};

/// Minimum remaining TTL threshold (~1 day at 5s ledgers).
const TTL_THRESHOLD: u32 = 17_280;
/// TTL extension bump (~30 days at 5s ledgers).
const TTL_BUMP: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidClaims = 2,
    InvalidDuration = 3,
    EnvelopeNotFound = 4,
    EnvelopeExpired = 5,
    AllClaimed = 6,
    AlreadyClaimed = 7,
    NotExpired = 8,
    NothingToReclaim = 9,
    Overflow = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Envelope {
    pub creator: Address,
    pub token: Address,
    pub total_amount: i128,
    pub remaining_amount: i128,
    pub total_claims: u32,
    pub claimed_count: u32,
    pub share_amount: i128,
    pub deadline: u64,
}

#[contracttype]
pub enum Key {
    Count,
    Envelope(u32),
    Claimed(u32, Address),
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_BUMP);
}

fn bump_persistent(env: &Env, key: &Key) {
    if env.storage().persistent().has(key) {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_BUMP);
    }
}

#[contract]
pub struct EnvelopeDrop;

#[contractimpl]
impl EnvelopeDrop {
    /// Create a new Red Envelope drop funded immediately by `creator`.
    pub fn create(
        env: Env,
        creator: Address,
        token: Address,
        total_amount: i128,
        total_claims: u32,
        duration_seconds: u64,
    ) -> Result<u32, Error> {
        creator.require_auth();
        if total_amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if total_claims == 0 {
            return Err(Error::InvalidClaims);
        }
        if duration_seconds == 0 {
            return Err(Error::InvalidDuration);
        }

        let share_amount = total_amount / (total_claims as i128);
        if share_amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let deadline = env
            .ledger()
            .timestamp()
            .checked_add(duration_seconds)
            .ok_or(Error::Overflow)?;

        let current: u32 = env.storage().instance().get(&Key::Count).unwrap_or(0);
        let id = current.checked_add(1).ok_or(Error::Overflow)?;
        env.storage().instance().set(&Key::Count, &id);

        token::Client::new(&env, &token).transfer(
            &creator,
            &env.current_contract_address(),
            &total_amount,
        );

        let env_obj = Envelope {
            creator: creator.clone(),
            token: token.clone(),
            total_amount,
            remaining_amount: total_amount,
            total_claims,
            claimed_count: 0,
            share_amount,
            deadline,
        };
        let env_key = Key::Envelope(id);
        env.storage().persistent().set(&env_key, &env_obj);

        bump_instance(&env);
        bump_persistent(&env, &env_key);

        env.events().publish(
            (symbol_short!("created"), id),
            (creator, token, total_amount, total_claims, deadline),
        );
        Ok(id)
    }

    /// Claim one share from an active envelope.
    pub fn claim(env: Env, id: u32, claimer: Address) -> Result<i128, Error> {
        claimer.require_auth();
        let env_key = Key::Envelope(id);
        let mut e: Envelope = env
            .storage()
            .persistent()
            .get(&env_key)
            .ok_or(Error::EnvelopeNotFound)?;

        if env.ledger().timestamp() > e.deadline {
            return Err(Error::EnvelopeExpired);
        }
        if e.claimed_count >= e.total_claims {
            return Err(Error::AllClaimed);
        }

        let claimed_key = Key::Claimed(id, claimer.clone());
        if env.storage().persistent().has(&claimed_key) {
            return Err(Error::AlreadyClaimed);
        }

        let next_count = e.claimed_count.checked_add(1).ok_or(Error::Overflow)?;
        let share = if next_count == e.total_claims {
            e.remaining_amount
        } else {
            e.share_amount
        };
        let next_remaining = e
            .remaining_amount
            .checked_sub(share)
            .ok_or(Error::Overflow)?;

        token::Client::new(&env, &e.token).transfer(
            &env.current_contract_address(),
            &claimer,
            &share,
        );

        e.claimed_count = next_count;
        e.remaining_amount = next_remaining;

        env.storage().persistent().set(&claimed_key, &true);
        env.storage().persistent().set(&env_key, &e);

        bump_instance(&env);
        bump_persistent(&env, &env_key);
        bump_persistent(&env, &claimed_key);

        env.events().publish(
            (symbol_short!("claimed"), id),
            (claimer, share, e.claimed_count, e.remaining_amount),
        );
        Ok(share)
    }

    /// Reclaim remaining unclaimed funds after expiry.
    pub fn reclaim(env: Env, id: u32) -> Result<i128, Error> {
        let env_key = Key::Envelope(id);
        let mut e: Envelope = env
            .storage()
            .persistent()
            .get(&env_key)
            .ok_or(Error::EnvelopeNotFound)?;
        e.creator.require_auth();

        if env.ledger().timestamp() <= e.deadline {
            return Err(Error::NotExpired);
        }
        if e.remaining_amount <= 0 {
            return Err(Error::NothingToReclaim);
        }

        let refund = e.remaining_amount;
        e.remaining_amount = 0;

        token::Client::new(&env, &e.token).transfer(
            &env.current_contract_address(),
            &e.creator,
            &refund,
        );
        env.storage().persistent().set(&env_key, &e);

        bump_instance(&env);
        bump_persistent(&env, &env_key);

        env.events()
            .publish((symbol_short!("reclaim"), id), (e.creator, refund));
        Ok(refund)
    }

    /// Read-only envelope state lookup.
    pub fn get(env: Env, id: u32) -> Result<Envelope, Error> {
        env.storage()
            .persistent()
            .get(&Key::Envelope(id))
            .ok_or(Error::EnvelopeNotFound)
    }

    /// Read-only check if `who` has already claimed from envelope `id`.
    pub fn has_claimed(env: Env, id: u32, who: Address) -> bool {
        env.storage().persistent().has(&Key::Claimed(id, who))
    }
}

#[cfg(test)]
mod test;

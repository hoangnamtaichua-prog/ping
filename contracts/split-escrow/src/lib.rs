#![no_std]
//! Ping Split escrow: collect equal USDC/XLM shares toward a goal, release or refund.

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
    InvalidDeadline = 2,
    SplitNotFound = 3,
    SplitClosed = 4,
    AlreadyPaid = 5,
    GoalNotMet = 6,
    NotRefundable = 7,
    NothingToRefund = 8,
    Overflow = 9,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Split {
    pub organizer: Address,
    pub token: Address,
    pub goal: i128,
    pub share: i128,
    pub deadline: u64,
    pub total: i128,
    pub released: bool,
}

#[contracttype]
pub enum Key {
    Count,
    Split(u32),
    Paid(u32, Address),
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
pub struct SplitEscrow;

#[contractimpl]
impl SplitEscrow {
    /// Create a new equal-share split escrow targeting `goal` before `deadline`.
    pub fn create(
        env: Env,
        organizer: Address,
        token: Address,
        goal: i128,
        share: i128,
        deadline: u64,
    ) -> Result<u32, Error> {
        organizer.require_auth();
        if goal <= 0 || share <= 0 {
            return Err(Error::InvalidAmount);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::InvalidDeadline);
        }

        let current: u32 = env.storage().instance().get(&Key::Count).unwrap_or(0);
        let id = current.checked_add(1).ok_or(Error::Overflow)?;
        env.storage().instance().set(&Key::Count, &id);

        let split = Split {
            organizer: organizer.clone(),
            token: token.clone(),
            goal,
            share,
            deadline,
            total: 0,
            released: false,
        };
        let split_key = Key::Split(id);
        env.storage().persistent().set(&split_key, &split);

        bump_instance(&env);
        bump_persistent(&env, &split_key);

        env.events().publish(
            (symbol_short!("created"), id),
            (organizer, token, goal, share, deadline),
        );
        Ok(id)
    }

    /// Contribute one equal share to an open split before its deadline.
    pub fn contribute(env: Env, id: u32, from: Address) -> Result<(), Error> {
        from.require_auth();
        let split_key = Key::Split(id);
        let mut split: Split = env
            .storage()
            .persistent()
            .get(&split_key)
            .ok_or(Error::SplitNotFound)?;

        if split.released || env.ledger().timestamp() >= split.deadline {
            return Err(Error::SplitClosed);
        }

        let paid_key = Key::Paid(id, from.clone());
        if env.storage().persistent().has(&paid_key) {
            return Err(Error::AlreadyPaid);
        }

        let next_total = split
            .total
            .checked_add(split.share)
            .ok_or(Error::Overflow)?;

        token::Client::new(&env, &split.token).transfer(
            &from,
            &env.current_contract_address(),
            &split.share,
        );

        split.total = next_total;
        env.storage().persistent().set(&paid_key, &true);
        env.storage().persistent().set(&split_key, &split);

        bump_instance(&env);
        bump_persistent(&env, &split_key);
        bump_persistent(&env, &paid_key);

        env.events().publish(
            (symbol_short!("contrib"), id),
            (from, split.share, split.total),
        );
        Ok(())
    }

    /// Release collected funds to the organizer once the goal is reached.
    pub fn release(env: Env, id: u32) -> Result<(), Error> {
        let split_key = Key::Split(id);
        let mut split: Split = env
            .storage()
            .persistent()
            .get(&split_key)
            .ok_or(Error::SplitNotFound)?;

        if split.released || split.total < split.goal {
            return Err(Error::GoalNotMet);
        }

        split.released = true;
        token::Client::new(&env, &split.token).transfer(
            &env.current_contract_address(),
            &split.organizer,
            &split.total,
        );
        env.storage().persistent().set(&split_key, &split);

        bump_instance(&env);
        bump_persistent(&env, &split_key);

        env.events().publish(
            (symbol_short!("released"), id),
            (split.organizer, split.total),
        );
        Ok(())
    }

    /// Refund a contributor's share after the deadline when the goal was missed.
    pub fn refund(env: Env, id: u32, who: Address) -> Result<(), Error> {
        let split_key = Key::Split(id);
        let split: Split = env
            .storage()
            .persistent()
            .get(&split_key)
            .ok_or(Error::SplitNotFound)?;

        if split.released || split.total >= split.goal || env.ledger().timestamp() < split.deadline
        {
            return Err(Error::NotRefundable);
        }

        let paid_key = Key::Paid(id, who.clone());
        if !env.storage().persistent().has(&paid_key) {
            return Err(Error::NothingToRefund);
        }

        env.storage().persistent().remove(&paid_key);
        token::Client::new(&env, &split.token).transfer(
            &env.current_contract_address(),
            &who,
            &split.share,
        );

        bump_instance(&env);
        bump_persistent(&env, &split_key);

        env.events()
            .publish((symbol_short!("refunded"), id), (who, split.share));
        Ok(())
    }

    /// Read-only lookup of a split escrow.
    pub fn get(env: Env, id: u32) -> Result<Split, Error> {
        env.storage()
            .persistent()
            .get(&Key::Split(id))
            .ok_or(Error::SplitNotFound)
    }

    /// Read-only check whether `who` currently has an active contribution.
    pub fn has_paid(env: Env, id: u32, who: Address) -> bool {
        env.storage().persistent().has(&Key::Paid(id, who))
    }
}

#[cfg(test)]
mod test;

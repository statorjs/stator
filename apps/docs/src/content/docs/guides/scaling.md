---
title: Scaling
description: "Stator runs as one process today. What that means, what to do within it, and where it is going."
sidebar:
  order: 14.5
---

A Stator app runs as **one process**. You scale it by giving that process a bigger machine, not by adding copies of it behind a load balancer. This page says why, what it means for a deployment, and what is being worked on.

## Why one process

Several things an app relies on are held in the process's memory, and nothing shares them with a second process.

- **The session lock.** Every change to a session takes a lock, so two requests for the same visitor cannot interleave and lose a write. The lock is in memory. Two processes would each hold their own, and could both write the same session at once.
- **Shared machines.** A [shared machine](/guides/shared-machines/) is one instance in memory. A second process would have its own instance, with its own state, and the two would drift. A saved snapshot assumes one writer.
- **Live updates.** A change is pushed to the live pages connected to the process that made it. Pages connected to another process would hear nothing.
- **Presence.** Who has a page open is read from this process's connections.
- **Timers and effects.** An `after` timer and an effect in flight live in the process that started them.
- **Ending sessions.** `endSessions` closes the live pages this process holds.

## What is not in the process

State that has to outlive a restart is stored outside it, when you configure a store.

- **Session state and claims** are in the session [store](/guides/persistence/). With Redis, a visitor's cart and sign-in survive a restart.
- **Shared machines with `persist: true`** are saved to the shared store and read back when the process starts.
- **Your own data** is in your own database.

So a restart loses no stored state. It drops the live connections, which reconnect and catch up, and any effect that was in flight, which does not run again.

## Within one process

Most of what an app does is waiting: on a database, an upstream API, a slow client. One Node process handles a great many of those at once. Three things keep its memory in check:

- **A session holds no memory between requests.** Its machines are loaded from the store for a request and let go after it. Only a live page keeps a session's machines loaded.
- **An instance of a machine with a key is let go when nobody needs it**, a minute after its last page closes or its last event, when it can be brought back.
- **A request body is limited**, to 1 MiB unless a route says otherwise.

What one process cannot spread is work that keeps the CPU busy, since JavaScript runs on one thread. Keep heavy computation out of guards, actions and selectors. Put it in an effect that calls a service or a worker of yours.

There are no capacity figures on this page, because none have been measured in a way worth publishing. Measure your own app under your own load before you rely on a number.

## Deploying

- **Run one replica.** Set your platform's instance count to one, and turn off autoscaling that would add a second.
- **A deploy is a restart.** A rolling deploy that runs the old and new process side by side is two processes, with the problems above. Stop the old one, then start the new one.
- **Live pages reconnect.** Each open page reconnects when the new process is up and is brought up to date in place. A page whose build changed reloads.
- **Use Redis for sessions** if a restart should not sign visitors out or empty their carts.
- **Expect a short gap.** Between stop and start, requests fail. Keep startup fast, and have the platform hold traffic until the new process answers.

## What not to do

Do not run two copies of an app behind a load balancer, even with sticky sessions and Redis. Sticky sessions keep one visitor on one process, which covers the session lock. They do nothing for shared machines, live updates, presence or ending sessions, which all span visitors.

If two parts of a product share nothing, they can be two apps, each with its own process and its own stores. That is two deployments, not one app scaled out.

## Where this is going

Running on more than one process is on the roadmap and under active investigation. It is not built, and there is no date.

The question being worked on is which design fits Stator best, not whether one exists. Several parts of the present architecture were chosen to keep that open:

- **A session machine holds nothing in the process between requests.** Each request reads its state from a store and writes it back.
- **A live connection reads from the store too**, so a change made elsewhere is something it can be told about.
- **A machine with a key is an independent unit.** Each instance has its own state, its own `load` and its own lifetime.
- **What a machine reads from another is declared ahead of time**, and is made ready before anything reads it.
- **What happens between machines is an event a flow delivers**, never a call from one machine into another.
- **A session's id is never handed to app code.** A session is named by a reference that survives the id changing.
- **State that matters is in a store and not in memory.**

None of that makes an app run on two processes today.

If you need more than one process now, Stator is not the right fit yet, and [Why Stator](/introduction/why-stator/#when-not-to-yet) says so too.

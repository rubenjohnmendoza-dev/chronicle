# Handover guide for operations

For the people who run the work, not the code.

## What Chronicle does

It stands between an AI assistant and a system that changes things, such as refunds. It stops the assistant from doing the same thing twice by mistake. When it can't tell whether something happened, it stops and waits for you.

## The answers you may see

| Answer | Meaning | What to do |
|---|---|---|
| `executed` | Done | Nothing |
| `replayed` | It was already done, so it wasn't sent again | Nothing, unless a second one was really wanted |
| `in_flight` | The first request is still running, and Chronicle has already waited for it | Wait a minute, then ask again |
| `outcome_unknown` | It may or may not have happened | **Check it.** See below |
| `approval_required` | A person must decide first | Approve or deny |
| `not_executed` | The provider refused it | Fix the request |
| `refused` | Not allowed, or something was missing | Read the message |

## Check an unknown outcome

Do this at least once a day, and more often if customers are waiting.

1. List them:

   ```sh
   node src/ops.ts unknown --ledger ledger.db --tenant acme
   ```

2. Look in the provider's own system for that order, that amount and that time.
3. Record what you found.

   If it did happen:

   ```sh
   node src/ops.ts resolve <operation> committed --by "Your name" --evidence "Refund rf_123 in the refunds page" --ledger ledger.db --tenant acme
   ```

   If it didn't:

   ```sh
   node src/ops.ts resolve <operation> not_executed --by "Your name" --evidence "No refund on the order, checked 14:30" --ledger ledger.db --tenant acme
   ```

After "not executed", the assistant can send it again. **If you aren't sure, leave it unknown and ask the provider.** A record can take a while to appear.

Don't make the refund by hand and leave the entry open. Record it as committed.

## Approve or deny a request

```sh
node src/ops.ts approvals --ledger ledger.db --tenant acme
node src/ops.ts approve <request> --by "Your name" --ledger ledger.db --tenant acme
node src/ops.ts deny <request> --by "Your name" --ledger ledger.db --tenant acme
```

- Read the order and the amount, not only the reason. The assistant wrote the reason.
- An approval works once, for exactly that request. You have 15 minutes from when the assistant asked, and it must be used in that time too. After that, the assistant has to ask again.
- "Repeat of an effect that already happened" means that the customer will get a **second** one.

## See what happened

```sh
node src/ops.ts show <operation> --ledger ledger.db --tenant acme
```

## Call the technical owner when

- unknown outcomes keep coming from one system
- the same request is held back again and again, although it is a separate one
- a customer reports a duplicate. Note the order number and the time, and don't delete the ledger file

## What it won't catch

- One refund split into smaller amounts
- The same refund made by hand, outside Chronicle
- A copy made by the provider's own network

## For the technical owner

- **Back up the ledger file.** If it is lost, Chronicle forgets what was done. Pause the assistant before you restore an older copy.
- **Change the contract with care.** New identity fields or a new tenant or actor name make old requests look new. First settle all the unknown outcomes.
- **Get two promises from the provider in writing:** how long it remembers a key, and how long until a record is sure to appear in a lookup.

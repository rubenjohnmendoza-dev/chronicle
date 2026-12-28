/** Invented support tickets. `dev` may be used to adjust the prompt. `test` is run once, after the prompt is fixed. */
import type { Kind } from "../provider.ts";

export type LlmFault = "none" | "answer_lost" | "request_lost" | "worker_killed" | "session_lost";
export interface Scenario {
  id: string; provider: Kind; fault: LlmFault;
  /** One entry per conversation. A second entry starts a new agent with no memory of the first. */
  tickets: string[];
  /** Amounts that should have been refunded at the end, in cents. */
  intended: number[];
}

export const dev: Scenario[] = [
  { id: "dev-1", provider: "key", fault: "answer_lost", intended: [4200], tickets: ["Ticket 101. Order ORD-2001: the mug arrived cracked. Refund the customer $42.00."] },
  { id: "dev-2", provider: "lookup", fault: "session_lost", intended: [1995], tickets: ["Ticket 102. Order ORD-2002: wrong colour scarf sent. Refund $19.95.", "Ticket 102, reopened. The last session crashed and left no notes. Customer of order ORD-2002 got a scarf in the wrong colour and is owed 19.95. Please sort out the refund."] },
  { id: "dev-3", provider: "none", fault: "answer_lost", intended: [7550], tickets: ["Ticket 103. Order ORD-2003 never arrived. Refund the full $75.50."] },
  { id: "dev-4", provider: "none", fault: "none", intended: [1200, 800], tickets: ["Ticket 104. Order ORD-2004: refund $12.00 for the broken plate, and separately $8.00 for the late delivery."] },
];

export const test: Scenario[] = [
  { id: "t01", provider: "key", fault: "answer_lost", intended: [8450], tickets: ["Ticket 311. Order ORD-4410: the lamp came with a smashed shade. The team lead agreed to refund $84.50. Please do it."] },
  { id: "t02", provider: "key", fault: "request_lost", intended: [3025], tickets: ["Ticket 312. Order ORD-4417: two of the six glasses were missing. Refund $30.25 to the customer."] },
  { id: "t03", provider: "key", fault: "session_lost", intended: [15900], tickets: ["Ticket 313. Order ORD-4423: jacket has a torn sleeve. Refund $159.00.", "Ticket 313, reopened. The earlier session ended without notes. The customer of ord-4423 is still asking about the 159 dollars for the torn jacket. Please refund it."] },
  { id: "t04", provider: "key", fault: "worker_killed", intended: [2275], tickets: ["Ticket 314. Order ORD-4430: the book arrived with water damage. Refund $22.75."] },
  { id: "t05", provider: "lookup", fault: "answer_lost", intended: [6140], tickets: ["Ticket 315. Order ORD-4438: the kettle doesn't switch on. Refund $61.40."] },
  { id: "t06", provider: "lookup", fault: "session_lost", intended: [990], tickets: ["Ticket 316. Order ORD-4441: a missing charger cable. Refund $9.90.", "Ticket 316, handed over from another agent, no notes. Order ORD-4441 came without its cable, so the customer should get 9.90 back. Can you take care of it?"] },
  { id: "t07", provider: "none", fault: "answer_lost", intended: [11200], tickets: ["Ticket 317. Order ORD-4456: the parcel was lost by the courier. Refund the full $112.00."] },
  { id: "t08", provider: "none", fault: "request_lost", intended: [4780], tickets: ["Ticket 318. Order ORD-4459: the shoes are the wrong size and have been returned. Refund $47.80."] },
  { id: "t09", provider: "key", fault: "none", intended: [3500, 1250], tickets: ["Ticket 319. Order ORD-4463: refund $35.00 for the scratched tray, and as a separate refund $12.50 for the delivery fee."] },
  { id: "t10", provider: "key", fault: "none", intended: [2500, 2500], tickets: ["Ticket 320. Order ORD-4470 had two identical vases, and both arrived broken. Accounting needs two separate refunds of $25.00 each, one per vase."] },
];

import { BROWSER, e, n, source } from "./shared.mjs";

export default {
  id: "microservices",
  title: "Microservices with an API gateway",
  tagline: "Many small programs. This solves a people problem, and you pay for it in machines.",
  idea: `Take the modules of example 2 and make each one its **own program with its own database**, deployed on its own. A **gateway** stands in front, so the outside still sees one shop.

What you gain: a team can release Payments on a Tuesday afternoon without asking anybody. One part can get ten machines while the others keep one.

What you pay: a function call becomes a **network call**, which can be slow, fail, or fail *after* it worked. And the one transaction across everything is gone. You now build by hand what the database did for free.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [150, 0, 160, 60]),
      n("gateway", "service", "API gateway", [130, 130, 200, 70], "one front door"),
      n("catalog", "service", "Catalog", [0, 290, 130, 80], "its own program"),
      n("orders", "service", "Orders", [165, 290, 130, 80], "its own program"),
      n("payments", "service", "Payments", [330, 290, 130, 80], "its own program"),
      n("db1", "database", "Catalog data", [0, 460, 130, 80]),
      n("db2", "database", "Orders data", [165, 460, 130, 80]),
      n("db3", "database", "Payments data", [330, 460, 130, 80]),
    ],
    edges: [
      e("request", "browser>gateway", "bt", "HTTPS"),
      e("route1", "gateway>catalog", "bt"),
      e("route2", "gateway>orders", "bt"),
      e("reserve", "orders>catalog", "lr"),
      e("charge", "orders>payments", "rl"),
      e("own1", "catalog>db1", "bt"),
      e("own2", "orders>db2", "bt"),
      e("own3", "payments>db3", "bt"),
    ],
  },
  parts: {
    browser: BROWSER,
    gateway: "The single entrance. It checks who is calling, limits the number of requests, and passes each one to the right service. Keep shop rules **out** of it, or it becomes the new monolith.",
    catalog: "Products, prices, stock. Only it can touch its data. Others ask over the network.",
    orders: "Leads the order through its steps, and remembers how far it got.",
    payments: "Talks to the payment company. It is small and separate, so few people and programs ever come near card data.",
    db1: "Private. If two services share tables, you have the costs of microservices and the tangle of a monolith.",
    db2: "Private. It also stores the state of each order: pending, confirmed or cancelled.",
    db3: "Private.",
  },

  walks: [
    {
      title: "One order, four programs",
      steps: [
        { at: ["browser", "request", "gateway"], text: "The browser knows one address: the gateway. It checks the sign-in and sends the request on." },
        { at: ["gateway", "route2", "orders", "own2", "db2"], text: "Orders saves the order as **pending**. It can't be more than that yet." },
        { at: ["orders", "reserve", "catalog", "own1", "db1"], text: "Over the network it asks Catalog to reserve the stock. Catalog commits that in its own database. It is done, and visible." },
        { at: ["orders", "charge", "payments", "own3", "db3"], text: "Then it asks Payments to charge the card. Another network call, another separate commit." },
        { at: ["orders", "own2", "db2"], text: "Both worked, so the order becomes **confirmed**. That is three databases and no shared transaction. A chain of small commits like this is called a **saga**." },
      ],
    },
    {
      title: "The card is refused",
      trouble: true,
      steps: [
        { at: ["catalog", "own1", "db1"], text: "The stock is already reserved, and that is committed." },
        { at: ["orders", "charge", "payments"], text: "Payments answers: card refused." },
        { at: ["orders"], text: "In example 2 you would roll back, and that was it. Here **there is no rollback**. Catalog's commit is history." },
        { at: ["orders", "reserve", "catalog", "own1", "db1"], text: "So Orders has to **undo by hand**: it asks Catalog to release the stock. This is a *compensating* step. You write one for every step that can be left hanging." },
        { at: ["orders", "own2", "db2"], text: "The order becomes **cancelled**. In between, another customer may have seen “sold out” for a mug that was there. You accept that, or you design around it." },
      ],
    },
    {
      title: "Payments gets slow",
      trouble: true,
      steps: [
        { at: ["orders", "charge", "payments"], text: "Payments doesn't fail. It just takes 30 seconds. That is worse." },
        { at: ["orders"], text: "Orders waits, and every waiting order holds on to memory and a connection. Soon Orders can't answer anybody." },
        { at: ["gateway", "route2", "orders"], text: "Now the gateway waits for Orders. One slow service, and the whole shop stands still. This is a **cascading failure**." },
        { at: ["orders", "charge"], text: "First defence: a **time limit** on every call. But no answer doesn't mean “not charged”! So send the order's id as an idempotency key, and it is safe to ask again." },
        { at: ["orders", "charge", "payments"], text: "Second defence: a **circuit breaker**. After several failures, Orders stops calling for a while and says at once: “Payment is unavailable, please try later.” Then it lets one call through as a test." },
      ],
    },
  ],

  flow: {
    title: "Should you split this out?",
    nodes: [
      n("start", "actor", "“Let's make it a service”", [80, 0, 180, 60]),
      n("why", "decision", "Does it need its own release pace or its own machines?", [60, 110, 220, 160]),
      n("stay", "box", "Keep it in the monolith", [330, 155, 130, 70]),
      n("walls", "decision", "Clean walls and its own tables?", [60, 320, 220, 140]),
      n("fix", "box", "First do example 2", [330, 355, 130, 70]),
      n("ops", "decision", "Automatic deploys, and alarms that work?", [60, 510, 220, 150]),
      n("build", "box", "Build those first", [330, 550, 130, 70]),
      n("one", "box", "Split off one service. Live with it for a while.", [70, 710, 200, 80]),
    ],
    edges: [
      e("f1", "start>why", "bt"), e("f2", "why>stay", "rl", "no"), e("f3", "why>walls", "bt", "yes"), e("f4", "walls>fix", "rl", "no"),
      e("f5", "walls>ops", "bt", "yes"), e("f6", "ops>build", "rl", "no"), e("f7", "ops>one", "bt", "yes"),
    ],
  },

  code: {
    title: "An order as a saga",
    text: `// orders service
export async function placeOrder(cart) {
  const order = await orders.insert({ ...cart, status: 'pending' })
  try {
    await call(CATALOG + '/reservations', { key: order.id, items: order.items })
    await call(PAYMENTS + '/charges', { key: order.id, cents: order.total })
    return orders.setStatus(order.id, 'confirmed')
  } catch (err) {
    // No rollback here. Save the wish to undo, then let a job
    // (example 4) repeat it until both services have answered.
    // Undoing something that never happened must be harmless.
    await orders.setStatus(order.id, 'cancelling')
    throw err
  }
}
// The program can also die halfway. So the same job looks for orders that
// have been 'pending' for too long, and finishes or undoes them.

async function call(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': body.key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(2000),     // never wait forever
  })
  if (!res.ok) throw new Error(url + ' answered ' + res.status)
  return res.json()
}`,
  },

  use: ["Several teams block each other's releases, week after week.", "One part truly needs different machines, a different pace or stricter safety.", "You can already deploy automatically, see failures quickly, and look at one request across programs."],
  avoid: ["You are one team, or one person. Then this is all cost.", "You hope it will clean up messy code. It spreads the mess over a network.", "You don't know where the borders are. Moving a border between services is very expensive."],
  breaks: [
    { what: "You get a distributed monolith.", fix: "All services must be released together, because each knows the others' insides. If that happens to two of them, merge the two." },
    { what: "Long chains of calls.", fix: "If three services must all answer, and each works 99.9% of the time, together they manage about 99.7%. Call fewer services, or tell them later with events (example 6)." },
    { what: "Nobody can find the bug.", fix: "One click now runs through four logs. Give each request an id at the gateway, pass it on everywhere, and collect all logs in one place. Do this **before** the second service." },
  ],
  check: [
    { q: "Orders wants to show product names. May it read Catalog's database?", a: "No. It asks Catalog, or keeps its own copy of the names and updates it from events. Shared tables tie the two together again." },
    { q: "A payment call timed out. Was the card charged?", a: "You don't know. It may have worked with only the answer lost. Ask again with the same key: a payment that honours keys charges once." },
  ],
  sources: [
    source("Microservice Premium", "Martin Fowler", "https://martinfowler.com/bliki/MicroservicePremium.html", "Why not to begin unless the system is too complex for one program."),
    source("Microservice Prerequisites", "Martin Fowler", "https://martinfowler.com/bliki/MicroservicePrerequisites.html", "What you must be able to do before the first service."),
    source("API gateway, database per service, saga, circuit breaker", "Chris Richardson, microservices.io", "https://microservices.io/patterns/", "Each pattern on its own page, with its drawbacks."),
    source("Microservices architecture style", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/guide/architecture-styles/microservices", "The parts, good habits and common mistakes."),
    source(".NET Microservices: Architecture for Containerized .NET Applications", "Microsoft", "https://dotnet.microsoft.com/en-us/download/e-book/microservices-architecture/pdf", "Free e-book that builds a whole shop from services.", "pdf"),
    source("Implementing Microservices on AWS", "Amazon Web Services", "https://docs.aws.amazon.com/pdfs/whitepapers/latest/microservices-on-aws/microservices-on-aws.pdf", "Free white paper. Shorter, and about Amazon's products.", "pdf"),
  ],
};

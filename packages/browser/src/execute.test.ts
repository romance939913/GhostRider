import { type Action, type AriaRoleName, StepResult } from "@ghostrider/shared";
import type { Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { type BrowserSession, launchBrowser } from "./browser.js";
import {
  type ExecuteOptions,
  execute,
  nearTextFor,
  resolveSecrets,
} from "./execute.js";

// Drives a real headless Chromium (see observe.test.ts).
let session: BrowserSession;

beforeAll(async () => {
  session = await launchBrowser();
}, 30_000);

afterAll(async () => {
  await session?.close();
});

// Short timeouts keep the "this should fail" tests fast.
const FAST: ExecuteOptions = { timeoutMs: 500, navigationTimeoutMs: 2_000 };

/** Fixture page. Buttons record clicks in window.clicked, the form records submits. */
const PAGE = `
  <h1>Shop</h1>
  <button onclick="window.clicked.push('buy')">Buy now</button>
  <button onclick="window.clicked.push('cart-0')">Add to cart</button>
  <button onclick="window.clicked.push('cart-1')">Add to cart</button>
  <button disabled>Sold out</button>
  <form onsubmit="event.preventDefault(); window.submitted = document.querySelector('#q').value">
    <label>Search <input id="q"></label>
  </form>
  <label>Password <input id="pw" type="password"></label>
  <label>Size <select id="size"><option>Small</option><option>Large</option></select></label>
  <button onclick="window.clicked.push('sign-in')"><i class="icon">&#xf090;</i> Sign in</button>
  <p id="late"></p>
  <script>
    window.clicked = [];
    window.submitted = null;
    setTimeout(() => { document.querySelector('#late').textContent = 'Order confirmed'; }, 200);
  </script>
`;

// A fresh tab per test. Reusing one tab leaks state between tests: after a
// failed navigation, Chromium loads its error page asynchronously, after
// goto() has already rejected, and that navigation lands in the next test.
let page: Page;

beforeEach(async () => {
  page = await session.context.newPage();
  await page.setContent(PAGE);
});

afterEach(async () => {
  await page.close();
});

async function run(
  action: Action,
  options: ExecuteOptions = FAST,
): Promise<StepResult> {
  const result = await execute(page, action, options);
  // Every result must be a valid trace StepResult.
  expect(StepResult.safeParse(result).success).toBe(true);
  return result;
}

const evaluate = <T>(expression: string) =>
  page.evaluate(expression) as Promise<T>;

describe("click", () => {
  it("clicks the element with the exact role and name", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Buy now" },
    });

    expect(result).toMatchObject({ ok: true, urlAfter: "about:blank" });
    expect(await evaluate("window.clicked")).toEqual(["buy"]);
  });

  it("reports element_not_found when nothing matches", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Checkout" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "element_not_found",
        message: 'No element matches button "Checkout"',
      },
    });
  });

  it("matches names exactly, not by substring", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Buy" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "element_not_found" },
    });
  });

  it("refuses to guess between duplicates", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Add to cart" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "ambiguous_target" },
    });
    if (!result.ok) expect(result.error.message).toContain("2 elements match");
    expect(await evaluate("window.clicked")).toEqual([]);
  });

  it("clicks the nth duplicate", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Add to cart", nth: 1 },
    });

    expect(result.ok).toBe(true);
    expect(await evaluate("window.clicked")).toEqual(["cart-1"]);
  });

  it("reports element_not_found for an nth that doesn't exist", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Add to cart", nth: 5 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "element_not_found" },
    });
  });

  it("waits for an nth that shows up late", async () => {
    await page.evaluate(() => {
      setTimeout(() => {
        const button = document.createElement("button");
        button.textContent = "Add to cart";
        button.onclick = () => document.body.append("late click");
        document.body.append(button);
      }, 200);
    });

    const result = await run({
      type: "click",
      target: { role: "button", name: "Add to cart", nth: 2 },
    });

    expect(result.ok).toBe(true);
    expect(await page.textContent("body")).toContain("late click");
  });

  it("times out on a disabled button", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Sold out" },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "timeout" } });
    if (!result.ok) expect(result.error.message).not.toContain("\n");
  });

  it("reports invalid_action for an unknown role", async () => {
    const result = await run({
      type: "click",
      // Not an ARIA role on purpose: the executor must reject it itself.
      target: { role: "not-a-role" as AriaRoleName, name: "Buy now" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_action" },
    });
  });
});

/** Three tiles of plain divs, like a typical shop. */
const SHOP = ["Backpack", "Bike Light", "Backpack Cover"]
  .map(
    (name) => `<div><div><b>${name}</b></div><div>Nice. <i>$9</i>
      <button onclick="document.title = '${name}'">Add to cart</button></div></div>`,
  )
  .join("");
const addToCart = { role: "button", name: "Add to cart" } as const;

describe("near", () => {
  const clickNear = (near: string) =>
    run({ type: "click", target: { ...addToCart, near } });

  it("clicks the match next to the text, wherever it is", async () => {
    await page.setContent(`<main>${SHOP}</main>`);
    expect((await clickNear("Bike Light")).ok).toBe(true);
    expect(await page.title()).toBe("Bike Light");

    // Reordered: the position changes, the product doesn't.
    await page.evaluate(() => {
      const main = document.querySelector("main");
      main?.prepend(...[...main.children].reverse());
    });
    await page.evaluate("document.title = ''");
    expect((await clickNear("bike  light")).ok).toBe(true);
    expect(await page.title()).toBe("Bike Light");
  });

  it("refuses to guess when several matches have the text", async () => {
    await page.setContent(`<main>${SHOP}</main>`);
    expect(await clickNear("Backpack")).toMatchObject({
      ok: false,
      error: { code: "ambiguous_target" },
    });
    expect(await page.title()).toBe("");
  });

  it("doesn't fall back to another match when the right one is gone", async () => {
    await page.setContent(`<main>${SHOP}</main>`);
    await page.evaluate(() => document.querySelectorAll("button")[1]?.remove());
    expect(await clickNear("Bike Light")).toMatchObject({
      ok: false,
      error: {
        code: "element_not_found",
        message: 'No element matches button "Add to cart" near "Bike Light"',
      },
    });
  });

  it("doesn't take the only match left for the right one", async () => {
    await page.setContent(`<main>${SHOP}</main>`);
    await page.evaluate(() => {
      const buttons = document.querySelectorAll("button");
      buttons[0]?.remove();
      buttons[1]?.remove();
    });
    expect((await clickNear("Bike Light")).ok).toBe(false);
    expect(await page.title()).toBe("");
  });

  it("works for asserts too", async () => {
    await page.setContent(`<main>${SHOP}</main>`);
    const see = (near: string) =>
      run({
        type: "assert",
        assertion: { kind: "elementVisible", target: { ...addToCart, near } },
      });
    expect((await see("Bike Light")).ok).toBe(true);
    expect((await see("Tent")).ok).toBe(false);
  });
});

describe("nearTextFor", () => {
  const find = async (nth: number | undefined, goal: string) => {
    await page.setContent(`<main>${SHOP}</main>`);
    return nearTextFor(page, { ...addToCart, nth }, goal);
  };

  it("finds what the goal calls the thing next to the target", async () => {
    expect(await find(1, "Add the bike light to the cart")).toBe("Bike Light");
    expect(await find(2, "Buy a Backpack Cover")).toBe("Backpack Cover");
  });

  it("finds nothing when the goal doesn't name it", async () => {
    expect(await find(1, "Add the second product to the cart")).toBe(undefined);
    expect(await find(1, "Buy a Backpack Cover")).toBe(undefined);
  });

  it("doesn't use text that other matches have too", async () => {
    // "Backpack" is also in "Backpack Cover", "Add to cart" in every tile.
    expect(await find(0, "Add to cart the Backpack")).toBe(undefined);
  });

  it("only matches whole words of the goal", async () => {
    await page.setContent(
      `<p>Art <button>Open</button></p><p>Music <button>Open</button></p>`,
    );
    const open = { role: "button", name: "Open", nth: 0 } as const;
    expect(await nearTextFor(page, open, "Start a party")).toBe(undefined);
    expect(await nearTextFor(page, open, "Open Art.")).toBe("Art");
  });

  it("is only for targets picked by position", async () => {
    expect(await find(undefined, "Add the bike light")).toBe(undefined);
    expect(await find(9, "Add the bike light")).toBe(undefined);
  });
});

describe("select", () => {
  it("picks an option of a native select by its label", async () => {
    const result = await run({
      type: "select",
      target: { role: "combobox", name: "Size" },
      option: "Large",
    });

    expect(result.ok).toBe(true);
    expect(await evaluate("document.querySelector('#size').value")).toBe(
      "Large",
    );
  });

  it("lists the real options when the label doesn't exist", async () => {
    const result = await run({
      type: "select",
      target: { role: "combobox", name: "Size" },
      option: "Medium",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "element_not_found" },
    });
    if (!result.ok)
      expect(result.error.message).toContain('Options: "Small", "Large"');
  });

  it("refuses a target that isn't a native select", async () => {
    const result = await run({
      type: "select",
      target: { role: "textbox", name: "Search" },
      option: "Large",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_action" },
    });
  });
});

describe("assert fieldValue", () => {
  it("checks the selected option of a native select", async () => {
    await run({
      type: "select",
      target: { role: "combobox", name: "Size" },
      option: "Large",
    });

    const result = await run({
      type: "assert",
      assertion: {
        kind: "fieldValue",
        target: { role: "combobox", name: "Size" },
        value: "Large",
      },
    });

    expect(result.ok).toBe(true);
  });

  it("checks the value of a text field", async () => {
    await run({
      type: "type",
      target: { role: "textbox", name: "Search" },
      text: "shoes",
    });

    const result = await run({
      type: "assert",
      assertion: {
        kind: "fieldValue",
        target: { role: "textbox", name: "Search" },
        value: "shoes",
      },
    });

    expect(result.ok).toBe(true);
  });

  it("fails with the actual value when it doesn't match", async () => {
    const result = await run({
      type: "assert",
      assertion: {
        kind: "fieldValue",
        target: { role: "combobox", name: "Size" },
        value: "Large",
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "assertion_failed",
        message: 'combobox "Size" has value "Small", expected "Large"',
      },
    });
  });
});

describe("icon fonts", () => {
  it("finds a button whose name starts with an icon glyph", async () => {
    const result = await run({
      type: "click",
      target: { role: "button", name: "Sign in" },
    });

    expect(result.ok).toBe(true);
    expect(await evaluate("window.clicked")).toEqual(["sign-in"]);
  });
});

describe("type", () => {
  it("fills a text field and presses Enter when submit is set", async () => {
    const result = await run({
      type: "type",
      target: { role: "textbox", name: "Search" },
      text: "running shoes",
      submit: true,
    });

    expect(result.ok).toBe(true);
    expect(await evaluate("window.submitted")).toBe("running shoes");
  });

  it("types the secret value, not the placeholder", async () => {
    const action: Action = {
      type: "type",
      target: { role: "textbox", name: "Password" },
      text: "{{secrets.password}}",
    };

    const result = await run(action, {
      ...FAST,
      secrets: { password: "secret_sauce" },
    });

    expect(result.ok).toBe(true);
    expect(await evaluate("document.querySelector('#pw').value")).toBe(
      "secret_sauce",
    );
    // The action (which goes into the trace) still holds the placeholder.
    expect(action.text).toBe("{{secrets.password}}");
  });

  it("types nothing when a secret is unknown", async () => {
    const result = await run({
      type: "type",
      target: { role: "textbox", name: "Password" },
      text: "{{secrets.adminPassword}}",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_action" },
    });
    expect(await evaluate("document.querySelector('#pw').value")).toBe("");
  });

  it("reports invalid_action when typing into a button", async () => {
    const result = await run({
      type: "type",
      target: { role: "button", name: "Buy now" },
      text: "hi",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_action" },
    });
  });
});

describe("assert", () => {
  it("passes when the text is visible", async () => {
    expect(
      (
        await run({
          type: "assert",
          assertion: { kind: "textVisible", text: "Shop" },
        })
      ).ok,
    ).toBe(true);
  });

  it("waits for text that appears shortly after", async () => {
    const result = await run({
      type: "assert",
      assertion: { kind: "textVisible", text: "Order confirmed" },
    });

    expect(result.ok).toBe(true);
  });

  it("fails with assertion_failed when the text never appears", async () => {
    const result = await run({
      type: "assert",
      assertion: { kind: "textVisible", text: "Payment declined" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "assertion_failed",
        message: 'Text "Payment declined" is not visible',
      },
    });
  });

  it("treats duplicates as fine for elementVisible", async () => {
    const result = await run({
      type: "assert",
      assertion: {
        kind: "elementVisible",
        target: { role: "button", name: "Add to cart" },
      },
    });

    expect(result.ok).toBe(true);
  });

  it("checks the URL against a regular expression", async () => {
    const pass = await run({
      type: "assert",
      assertion: { kind: "urlMatches", pattern: "^about:blank$" },
    });
    const fail = await run({
      type: "assert",
      assertion: { kind: "urlMatches", pattern: "/inventory\\.html$" },
    });

    expect(pass.ok).toBe(true);
    expect(fail).toMatchObject({
      ok: false,
      error: { code: "assertion_failed" },
    });
  });
});

describe("navigate", () => {
  it("loads the URL and reports where it ended up", async () => {
    const url = "data:text/html,<h1>Second page</h1>";
    const result = await run({ type: "navigate", url });

    expect(result).toMatchObject({ ok: true, urlAfter: url });
  });

  it("reports navigation_failed when the site is unreachable", async () => {
    // Port 1 on localhost refuses connections immediately; no network needed.
    const result = await run({ type: "navigate", url: "http://127.0.0.1:1/" });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "navigation_failed" },
    });
  });
});

describe("done", () => {
  it("succeeds without touching the page", async () => {
    const result = await run({
      type: "done",
      success: true,
      summary: "All good",
    });

    expect(result).toMatchObject({ ok: true, urlAfter: "about:blank" });
  });
});

describe("run id", () => {
  it("fills in {{run.id}} in what it types and checks", async () => {
    const options = { ...FAST, runId: "a1b2c3" };
    const typed = await run(
      {
        type: "type",
        target: { role: "textbox", name: "Search" },
        text: "ghost+{{run.id}}@a.test",
      },
      options,
    );
    const checked = await run(
      {
        type: "assert",
        assertion: {
          kind: "fieldValue",
          target: { role: "textbox", name: "Search" },
          value: "ghost+{{run.id}}@a.test",
        },
      },
      options,
    );

    expect([typed.ok, checked.ok]).toEqual([true, true]);
    expect(await evaluate("document.querySelector('#q').value")).toBe(
      "ghost+a1b2c3@a.test",
    );
  });

  it("types nothing without a run id", async () => {
    const result = await run({
      type: "type",
      target: { role: "textbox", name: "Search" },
      text: "ghost+{{run.id}}@a.test",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_action" },
    });
    expect(await evaluate("document.querySelector('#q').value")).toBe("");
  });
});

describe("resolveSecrets", () => {
  it("replaces every placeholder and leaves other text alone", () => {
    expect(
      resolveSecrets("{{secrets.user}}:{{secrets.pass}} at {{host}}", {
        user: "u",
        pass: "p",
      }),
    ).toBe("u:p at {{host}}");
  });

  it("throws on an unknown secret", () => {
    expect(() => resolveSecrets("{{secrets.nope}}", {})).toThrow(
      'Unknown secret "nope"',
    );
  });
});

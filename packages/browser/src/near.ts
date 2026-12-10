import type { Locator } from "playwright";

/** Shorter text ("a", "to") is too likely to be in the goal by accident. */
const MIN_NEAR_TEXT_CHARS = 3;

interface Card {
  /** All visible text. */
  text: string;
  /** Each piece of text on its own, e.g. a product's name. */
  parts: string[];
}

/**
 * The text around each match: its card is the largest ancestor that holds no
 * other match. In a product grid that's the product's tile, in a list the
 * list item, in a table the row. No markup conventions needed.
 *
 * Empty for a single match. Its card would be the whole page, where every
 * text counts as near: when the Backpack is sold out, the one "Add to cart"
 * left must not be mistaken for the Backpack's.
 */
async function cardsOf(matches: Locator): Promise<Card[]> {
  const cards = await matches.evaluateAll((elements) =>
    elements.map((element) => {
      let card = element;
      while (
        card.parentElement &&
        !elements.some((e) => e !== element && card.parentElement?.contains(e))
      ) {
        card = card.parentElement;
      }

      const parts: string[] = [];
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) parts.push(walker.currentNode.nodeValue ?? "");
      // biome-ignore lint/performance/useDomNodeTextContent: only visible text, with spaces between blocks
      return { text: (card as HTMLElement).innerText ?? "", parts };
    }),
  );
  return cards.length < 2 ? [] : cards;
}

/** Indexes of the matches whose card contains `text`. */
export async function indexesNear(
  matches: Locator,
  text: string,
): Promise<number[]> {
  return indexesContaining(await cardsOf(matches), text);
}

/**
 * Finds text that tells the `nth` match apart from the others and that the
 * user wrote in the goal, e.g. "Sauce Labs Backpack".
 *
 * Only text from the goal: the user named that thing, so it should stay. Any
 * other text may be there by chance. For "open the first article", today's
 * headline identifies the link too, but the check would break tomorrow.
 */
export async function findNearText(
  matches: Locator,
  nth: number,
  goal: string,
): Promise<string | undefined> {
  const cards = await cardsOf(matches);
  const parts = cards[nth]?.parts.map(collapseSpaces) ?? [];

  return (
    [...new Set(parts)]
      .filter(
        (text) => text.length >= MIN_NEAR_TEXT_CHARS && mentions(goal, text),
      )
      // The longest is the most specific.
      .sort((a, b) => b.length - a.length)
      // Found the way a replay will, and only in this match's card.
      .find((text) => {
        const indexes = indexesContaining(cards, text);
        return indexes.length === 1 && indexes[0] === nth;
      })
  );
}

function indexesContaining(cards: Card[], text: string): number[] {
  const wanted = collapseSpaces(text).toLowerCase();
  return cards.flatMap((card, i) =>
    collapseSpaces(card.text).toLowerCase().includes(wanted) ? [i] : [],
  );
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Is `text` in `goal`, as whole words? */
function mentions(goal: string, text: string): boolean {
  const pad = (s: string) =>
    ` ${s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()} `;
  const words = pad(text);
  return words.trim() !== "" && pad(goal).includes(words);
}

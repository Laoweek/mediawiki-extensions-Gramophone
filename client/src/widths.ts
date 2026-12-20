/**
 * Container queries for browsers without them (before Chrome 106, Firefox 110 and Safari 16). The
 * player and the table row change layout with their own width, not the window's. In these browsers
 * the host lists in data-gramophone-under every breakpoint its width is at or under, and the
 * shadow styles (rewritten by underRules) and the placeholder's skeleton key on that list.
 */

const ATTR = 'data-gramophone-under';
/** The max-width of every @container rule, in rem, in the player and row styles and the placeholder. */
export const BREAKPOINTS = [34.99, 19.99, 17.99, 16.49, 13.99, 11.99, 11.49, 8.49, 5.49];

const supported = typeof CSS !== 'undefined' && CSS.supports('container-type', 'inline-size');
let observer: ResizeObserver | null = null;

/**
 * Sets the lists in the next frame: a list changes the height of its host, and a size change
 * inside the observer's callback is an error (ResizeObserver loop completed with undelivered
 * notifications).
 */
function update(entries: ResizeObserverEntry[]): void {
	const widths = entries.map((entry) => [entry.target, entry.contentRect.width] as const);
	requestAnimationFrame(() => {
		const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
		for (const [host, width] of widths) {
			if (!host.isConnected) {
				observer!.unobserve(host);
				continue;
			}
			const under = BREAKPOINTS.filter((max) => width / rem <= max).join(' ');
			if (host.getAttribute(ATTR) !== under) host.setAttribute(ATTR, under);
		}
	});
}

/** Keeps the breakpoint list of a player host current, where the browser has no container queries. */
export function watchWidth(host: HTMLElement): void {
	if (supported) return;
	if (!observer) observer = new ResizeObserver(update);
	observer.observe(host);
}

function closingBrace(css: string, open: number): number {
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === '{') depth++;
		else if (css[i] === '}' && --depth === 0) return i;
	}
	throw new Error('Unbalanced braces in a style sheet');
}

/**
 * The shadow style sheet for this browser. Without container queries, each
 * `@container (max-width: Nrem)` block becomes its rules for hosts whose list has N. Comments
 * must be gone (the build minifies the sheets) and selectors must not hold commas in parentheses.
 */
export function underRules(css: string, host = ''): string {
	if (supported) return css;
	let out = '';
	let i = 0;
	while (i < css.length) {
		const open = css.indexOf('{', i);
		if (open < 0) return out + css.slice(i);
		const close = closingBrace(css, open);
		const head = css.slice(i, open).trim();
		const body = css.slice(open + 1, close);
		const query = /^@container \(max-width: ?([\d.]+)rem\)$/.exec(head);
		if (query) out += underRules(body, `:host([${ATTR}~="${query[1]}"]) `);
		else if (head[0] === '@') out += head + '{' + underRules(body, host) + '}';
		else out += (host ? head.split(',').map((selector) => host + selector).join(',') : head) + '{' + body + '}';
		i = close + 1;
	}
	return out;
}

// Checks the demo page in each browser engine: every tag mounts without errors or layout shift,
// styles and theming apply, and players and buttons play, seek, change track and speed, show
// lyrics, and open the volume popover and the track menu. visual-check.mjs checks the details
// in Google Chrome only.
//
//   node scripts/compat-check.mjs                            Google Chrome, Firefox and WebKit from playwright-core
//   node scripts/compat-check.mjs --browsers=firefox,webkit  some of them (chrome, chromium, firefox, webkit)
//   node scripts/compat-check.mjs --rl                       also the ResourceLoader-minified copy (scripts/rl-minify.sh)
//   sh scripts/compat-2021.sh                                the oldest browsers of Baseline 2021, in Docker
//
// Audio and cover requests get a generated silent WAV file and SVG in place of the demo media, so
// the check makes no sound and needs no network and no AAC decoder (Playwright's Chromium has
// none). Writes screenshots to demo/screenshots/compat/<browser>-<version>/ and prints one line per
// check.
//
// compat-2021.sh runs this file with Node 14 and Playwright 1.15, the versions in Playwright's
// Docker images from 2021, so it uses no newer syntax or API. GRAMOPHONE_PLAYWRIGHT names the
// playwright-core folder to load in place of client/node_modules/playwright-core.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startServer } from './serve.mjs';
import { SONGS } from '../../scripts/demo-media.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const playwright = await import(process.env.GRAMOPHONE_PLAYWRIGHT ? path.join(process.env.GRAMOPHONE_PLAYWRIGHT, 'index.js') : 'playwright-core');
const { chromium, firefox, webkit } = playwright.default || playwright;

const option = (name, fallback) => {
	const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
	return arg ? arg.slice(name.length + 3) : fallback;
};
const BROWSERS = option('browsers', 'chrome,firefox,webkit').split(',');
const BUNDLES = process.argv.includes('--rl') ? ['', 'bundle=rl&'] : [''];
// GRAMOPHONE_DEMO_PORT picks another port when 8768 is taken.
const PORT = Number(process.env.GRAMOPHONE_DEMO_PORT) || 8768;
const BASE = `http://127.0.0.1:${PORT}/client/demo/`;

/** A 30-second silent WAV file, 8 kHz, 16-bit mono. */
function silence() {
	const rate = 8000;
	const samples = rate * 30;
	const wav = Buffer.alloc(44 + samples * 2);
	wav.write('RIFF', 0);
	wav.writeUInt32LE(36 + samples * 2, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(rate, 24);
	wav.writeUInt32LE(rate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(samples * 2, 40);
	return wav;
}

const substitutes = new Map();
const audio = { type: 'audio/wav', body: silence() };
const cover = { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#7c8db5"/></svg>') };
for (const song of SONGS) {
	substitutes.set(`/client/demo/media/${song.slug}.m4a`, audio);
	substitutes.set(`/client/demo/media/${song.cover}.jpg`, cover);
}
const server = await startServer(PORT, substitutes);

const results = [];
function check(name, ok, detail) {
	results.push({ name, ok: !!ok });
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
}

const S = '#demo-single .ext-gramophone';
const P = '#demo-playlist .ext-gramophone';
const B = '#demo-tracklist .ext-gramophone-button';
const R = '#demo-tracks tr:nth-child(2) .ext-gramophone-player';

/** Joins the items, each once, with how often it occurs: "a ×3; b". */
function groupCount(items) {
	const counts = new Map();
	for (const item of items) counts.set(item, (counts.get(item) || 0) + 1);
	return Array.from(counts, ([item, n]) => (n > 1 ? `${item} ×${n}` : item)).join('; ');
}

const mounted = (page) =>
	page.waitForFunction(() => window.gramophoneLoaded === true && Array.from(document.querySelectorAll('.ext-gramophone')).every((h) => h.shadowRoot), null, { timeout: 20000 });
const audioState = (page, sel) =>
	page.evaluate((s) => {
		const a = document.querySelector(s).shadowRoot.querySelector('audio');
		return a
			? { t: a.currentTime, d: a.duration, paused: a.paused, rate: a.playbackRate, src: a.currentSrc, ready: a.readyState, network: a.networkState, error: a.error && a.error.code }
			: null;
	}, sel);
const waitPlaying = (page, sel, min) =>
	page
		.waitForFunction(
			([s, m]) => {
				const a = document.querySelector(s).shadowRoot.querySelector('audio');
				return a && !a.paused && a.currentTime > m;
			},
			[sel, min || 0.3],
			{ timeout: 20000 },
		)
		.catch(async () => {
			throw new Error(`${sel} did not play: ${JSON.stringify(await audioState(page, sel))}`);
		});
// Whether a popover of the host is shown: by the Popover API, or by the hidden attribute where the
// browser has no Popover API. Resolves to its size, or null.
const shownPopover = (page, sel, cls) =>
	page.evaluate(
		([s, c]) => {
			const el = document.querySelector(s).shadowRoot.querySelector('.pop.' + c);
			if (!el) return null;
			let open;
			try {
				open = el.matches(':popover-open');
			} catch (e) {
				open = !el.hidden;
			}
			const r = el.getBoundingClientRect();
			return open && r.width > 0 && r.height > 0 ? { width: Math.round(r.width), height: Math.round(r.height), items: el.querySelectorAll('.menu-item').length } : null;
		},
		[sel, cls],
	);

async function checkBrowser(name) {
	const type = { chrome: chromium, chromium, firefox, webkit }[name];
	if (!type) throw new Error(`unknown browser ${name}`);
	const browser = await type.launch({
		channel: name === 'chrome' ? 'chrome' : undefined,
		args: type === chromium ? ['--autoplay-policy=no-user-gesture-required'] : [],
		firefoxUserPrefs: type === firefox ? { 'media.autoplay.default': 0 } : undefined,
	});
	const label = `${name} ${browser.version()}`;
	const shots = path.resolve(here, '../demo/screenshots/compat', `${name}-${browser.version()}`);
	await mkdir(shots, { recursive: true });
	const errors = [];
	const dialogs = [];
	console.log(`\n${label}`);

	async function open(query, { width = 1280, height = 900, scheme = 'light' } = {}) {
		const ctx = await browser.newContext({ viewport: { width, height }, locale: 'en-US', colorScheme: scheme });
		const page = await ctx.newPage();
		page.on('console', (m) => {
			// Expected: the deliberately broken demo URLs (404 audio, 404 lyrics).
			if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${query}: ${m.text()}`);
		});
		page.on('pageerror', (e) => errors.push(`${query}: ${e.message}`));
		page.on('dialog', (d) => {
			dialogs.push(`${query}: ${d.type()} ${d.message()}`);
			d.dismiss().catch(() => {});
		});
		await page.goto(BASE + '?' + query, { waitUntil: 'load' });
		return { page, close: () => ctx.close() };
	}

	async function step(title, fn) {
		try {
			await fn();
		} catch (e) {
			check(`${label}: ${title}`, false, e.message.split('\n')[0]);
		}
	}

	for (const Q of BUNDLES) {
		const bundle = Q ? ' (ResourceLoader-minified)' : '';

		await step(`mount${bundle}`, async () => {
			for (const width of [1280, 375]) {
				const { page, close } = await open(`${Q}hold`, { width });
				const measure = () =>
					page.evaluate(() =>
						Array.from(document.querySelectorAll('.ext-gramophone')).map((el) => {
							const r = el.getBoundingClientRect();
							return { id: (el.closest('[id]') || {}).id, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, hidden: el.hidden };
						}),
					);
				const before = await measure();
				await page.evaluate(() => window.gramophoneLoad());
				await mounted(page);
				const after = await measure();
				const counts = await page.evaluate(() => {
					const hosts = Array.from(document.querySelectorAll('.ext-gramophone'));
					return { hosts: hosts.length, drawn: hosts.filter((h) => h.shadowRoot.childElementCount).length };
				});
				// hidemissing=yes buttons whose file is missing are meant to disappear.
				const shifts = before
					.map((b, i) => Object.assign({}, b, { h2: after[i].h, w2: after[i].w, gone: after[i].hidden }))
					.filter((d) => !d.gone && (Math.abs(d.h - d.h2) > 0.5 || Math.abs(d.w - d.w2) > 0.5));
				check(
					`${label}: all ${counts.hosts} tags mount @${width}px${bundle}, without layout shift`,
					counts.drawn === counts.hosts && shifts.length === 0,
					groupCount(shifts.map((d) => `${d.id} ${d.w}x${d.h} -> ${d.w2}x${d.h2}`)),
				);
				await close();
			}
		});

		await step(`styles${bundle}`, async () => {
			for (const [query, opts, file] of [
				[Q, {}, 'light-1280'],
				[`${Q}theme=night`, {}, 'night-1280'],
				[`${Q}theme=os`, { scheme: 'dark' }, 'dark-os-1280'],
				[Q, { width: 375, height: 812 }, 'narrow-375'],
			]) {
				const { page, close } = await open(query, opts);
				await mounted(page);
				await page.waitForTimeout(400);
				if (!Q) await page.screenshot({ path: `${shots}/${file}.png`, fullPage: true });
				const style = await page.evaluate(() => {
					const r = document.querySelector('#demo-single .ext-gramophone').shadowRoot;
					const play = r.querySelector('.play').getBoundingClientRect();
					return { card: getComputedStyle(r.querySelector('.card')).backgroundColor, play: Math.round(play.width) + 'x' + Math.round(play.height) };
				});
				const card = /night|os/.test(query) ? 'rgb(28, 28, 31)' : 'rgb(255, 255, 255)';
				check(`${label}: ${file}${bundle}: the player is styled`, style.card === card && style.play !== '0x0', JSON.stringify(style));
				const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
				check(`${label}: ${file}${bundle}: no horizontal page overflow`, overflow <= 0, `${overflow}px`);
				await close();
			}
			const { page, close } = await open(Q);
			await mounted(page);
			const t = await page.evaluate(() => {
				const r = document.querySelector('#demo-themed .ext-gramophone-player').shadowRoot;
				const css = (sel, prop) => getComputedStyle(r.querySelector(sel))[prop];
				return { radius: css('.card', 'borderTopLeftRadius'), font: css('.title', 'fontFamily'), play: css('.play', 'backgroundColor'), dl: css('.dl', 'display'), cover: css('.cover', 'width') };
			});
			check(
				`${label}: ::part() rules, tokens and the style attribute apply${bundle}`,
				t.radius === '0px' && /Georgia/.test(t.font) && t.play === 'rgb(58, 113, 148)' && t.dl === 'none' && t.cover === '120px',
				JSON.stringify(t),
			);
			await close();
		});

		await step(`player${bundle}`, async () => {
			const { page, close } = await open(Q);
			await mounted(page);
			await page.click(`${S} >> .play`);
			await waitPlaying(page, S);
			const host = await page.evaluate((s) => [document.querySelector(s).dataset.gramophoneLayout, document.querySelector(s).dataset.gramophoneState].join(), S);
			check(`${label}: play starts playback and sets the host state${bundle}`, host === 'card,playing', host);

			const box = await (await page.$(`${S} >> .seek-slider`)).boundingBox();
			await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
			await page.waitForFunction((s) => {
				const a = document.querySelector(s).shadowRoot.querySelector('audio');
				return !a.seeking && a.currentTime > 12;
			}, S, { timeout: 5000 }).catch(() => {});
			const st = await audioState(page, S);
			check(`${label}: a click on the seek bar seeks to 50%${bundle}`, Math.abs(st.t / st.d - 0.5) < 0.06, `${st.t.toFixed(1)}/${st.d.toFixed(1)}`);

			await page.click(`${S} >> .vol`);
			await page.waitForTimeout(250);
			const vol = await shownPopover(page, S, 'vol-pop');
			check(`${label}: the volume popover opens${bundle}`, vol && (await page.getAttribute(`${S} >> .vol`, 'aria-expanded')) === 'true', JSON.stringify(vol));
			if (!Q) await page.screenshot({ path: `${shots}/volume-popover.png` });
			await page.keyboard.press('Escape');
			await page.waitForTimeout(150);
			check(`${label}: Escape closes the volume popover${bundle}`, !(await shownPopover(page, S, 'vol-pop')));
			await page.click(`${S} >> .speed`);
			await page.waitForTimeout(250);
			await page.click(`${S} >> [data-rate="1.5"]`);
			await page.waitForTimeout(150);
			check(`${label}: the speed menu sets 1.5x${bundle}`, (await audioState(page, S)).rate === 1.5);

			await page.click(`${P} >> .play`);
			await waitPlaying(page, P);
			check(`${label}: starting another player pauses the first${bundle}`, (await audioState(page, S)).paused);
			await page.click(`${P} >> .next`);
			await waitPlaying(page, P, 0.1);
			check(`${label}: next switches to track 2${bundle}`, (await audioState(page, P)).src.indexOf('diva-of-the-battlefield') >= 0);
			await page.click(`${P} >> .row[data-index="0"]`);
			await waitPlaying(page, P, 0.1);
			await page.click(`${P} >> .btn[aria-label="Lyrics"]`);
			await page.waitForSelector(`${P} >> .line`);
			await page.evaluate((s) => {
				document.querySelector(s).shadowRoot.querySelector('audio').currentTime = 18.2;
			}, P);
			const line = await page
				.waitForFunction((s) => {
					const a = document.querySelector(s).shadowRoot.querySelector('.line.active');
					return a && a.getAttribute('data-time') === '18' && a.textContent;
				}, P, { timeout: 5000 })
				.then((h) => h.jsonValue(), () => null);
			check(`${label}: lyrics highlight the line being sung${bundle}`, !!line && line.indexOf('Line A has two timestamps') === 0, String(line));
			if (!Q) await (await page.$('#demo-playlist')).screenshot({ path: `${shots}/lyrics.png` });

			await page.click(B);
			await waitPlaying(page, B, 0.6);
			const ring = await page.evaluate((s) => Number(document.querySelector(s).shadowRoot.querySelector('.ring-fg').getAttribute('stroke-dashoffset')), B);
			check(`${label}: a play button plays, its ring advances, and the player stops${bundle}`, ring < 92.6 && (await audioState(page, P)).paused, `dashoffset ${ring}`);

			await page.click(`${R} >> .play`, { button: 'right' });
			await page.waitForTimeout(200);
			const menu = await shownPopover(page, R, 'ctx');
			check(`${label}: a right-click opens the track menu${bundle}`, menu && menu.items === 2, JSON.stringify(menu));
			if (!Q) await page.screenshot({ path: `${shots}/track-menu.png` });
			await page.mouse.click(5, 5);
			await page.waitForTimeout(150);
			check(`${label}: a click elsewhere closes the track menu${bundle}`, !(await shownPopover(page, R, 'ctx')));
			await close();
		});
	}

	await browser.close();
	check(`${label}: no console errors or uncaught exceptions`, errors.length === 0, errors.slice(0, 5).join(' | '));
	check(`${label}: no dialog opened (hostile text never runs)`, dialogs.length === 0, dialogs.slice(0, 5).join(' | '));
}

for (const name of BROWSERS) {
	try {
		await checkBrowser(name);
	} catch (e) {
		check(`${name}: launch`, false, e.message.split('\n')[0]);
	}
}
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${path.relative(process.cwd(), path.resolve(here, '../demo/screenshots/compat'))}/`);
process.exit(failed.length ? 1 : 0);

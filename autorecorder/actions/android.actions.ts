/**
 * Demo segment on the Android emulator. The recorder's browser shows the device mirror
 * (android-mirror.ts); everything the "person" does goes to the device through adb: open the page by
 * deep link, tap the composer, paste the prompt, tap send, wait for the screen to settle. With a
 * browser page (a take), the cursor glides to the matching spot on the mirrored screen before each tap,
 * so the clip reads like someone clicking in the emulator window. Without one (tools/probe-android.mts)
 * the same steps run with no cursor.
 *
 * Verdicts: red box, app died, no new text after the prompt -> ctx.fail.
 * Per-page prompt, send label and extra steps: tools/probe-prompts.json (read per take).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from 'playwright';
import { type ActionContext, type PageActionHandler, type PageRecordConfig } from '../core/types';
import { humanClick, humanGlide, sleep } from '../core/overlays/cursor';
import { checkpoint, mark } from '../core/timeline';
import { voiceGate, voiceHoldMs } from '../core/voice';
import { beforeNotepad, isFlowV2, V2_TIMING } from '../core/finding-flow';
import { registerDocEvidence } from '../core/doc-evidence';
import { loadFindings } from '../core/findings';
import { closeNotepad, openNotepad, typeInNotepad } from '../core/overlays/notepad';
import { humanizeNote } from '../core/overlays/note-style';
import { typedPrompt } from '../core/prompt-style';
import {
  appAlive, byLabel, center, dump, inputText, isRedbox, isStruckThrough, logcat, openDeepLink, screencap, sh, tapXY, texts, withDeviceLock,
  type UiNode,
} from './adb';

/**
 * Finding clips (❌/⚠️, level 1): doc highlight before the IDE, Notepad after the demo. Level 2
 * (KNOWN_ISSUE, already reported): the clip ends after the demo. Notes and evidence live on each
 * page's `finding` record in assignment.json (core/findings.ts).
 */
export const { FINDING_NOTES, FINDING_EVIDENCE, KNOWN_ISSUE } = loadFindings();
registerDocEvidence(FINDING_EVIDENCE, { skip: KNOWN_ISSUE });

const log = (what: string, detail = '') => console.log(`   📱 ${what}${detail ? `: ${detail}` : ''}`);

/** Steps before the prompt or after the reply: tap a node by its text, wait N seconds, or wait for a text. */
type ThenStep = {
  tap?: string; wait?: number; waitfor?: string; timeout?: number;
  /** with waitfor/waitMatch: the take fails when the text never shows (the page's own result, not a pacing wait) */ required?: boolean;
  /** wait (up to `timeout` s) for a screen text matching this regex; a warning when it never shows, a failure with `required` */ waitMatch?: string;
  /** replace the text of the app field that holds `from` with `to`, then wait until the app shows `shows` */ setText?: { from: string; to: string; shows: string };
  /** a second chat message, sent once: type it, tap Send, wait up to `timeout` s for a new text holding `expect` */ ask?: { prompt: string; expect: string; timeout?: number };
  /** device px (or fractions <= 1 of the screen): x1,y1,x2,y2 */ swipe?: [number, number, number, number];
  /** press Back only while the soft keyboard is up */ hideKeyboard?: boolean;
  /** swipe a bottom sheet up (up to N times) until a text field shows */ revealInput?: number;
  /** tap a list item whose tap toggles a strike-through (a done task), then check the screen shows it struck
   *  through; retried twice, then the take fails as harness trouble (the page's tap never registered) */ tapStrike?: string;
  /** drag a bottom sheet up by the node with this text (its header), so the sheet's content is on screen */ dragUp?: string;
  /** HARNESS: tap `open`, pick `pick` in the system picker, wait up to `settle` s for the chip; no chip -> reopen the page and pick again (`retries`) */
  attach?: { open: string; pick: string; retries?: number; settle?: number };
};
export type PromptCfg = {
  prompt?: string; tap?: string; settle?: number; timeout?: number; noInput?: boolean; then?: ThenStep[];
  /** steps before typing (e.g. open a modal) */ before?: ThenStep[];
  /** steps right after the Send tap, before the reply wait (e.g. bring a sheet back up) */ afterSend?: ThenStep[];
  /** which text field is the chat composer */ input?: 'first' | 'last';
  /** hide the soft keyboard before tapping Send (a composer under the keyboard) */ hideKeyboardBeforeSend?: boolean;
  /** the page's result is the screen going back to how it started (no new text): skip the "never replied" check; its `required` steps check the result */ sameScreenAtEnd?: boolean;
  /** a text that must be on screen at the end (the page's visible result) */ expect?: string;
};

/**
 * HARNESS (recorder): screen texts that can count as the agent's reply. Run 47351624680 (2026-12-04): the
 * `reply` checkpoint passed on "Type a message..." alone. The baseline is taken while the prompt sits in the
 * composer, so once Send clears it uiautomator reports the empty EditText's placeholder as its text, which
 * looked new. A text field's own text (placeholder, hint or what was typed) is never a reply, and neither are
 * the dev build's overlays (LogBox warning toast and its count badge, the Fast Refresh banner).
 */
const DEV_OVERLAY = /^(!|\d{1,3}|!, Open debugger to view warnings\.?|Open debugger to view warnings\.?|Dismiss|Fast Refresh disconnected.*)$/i;
export function replyTexts(nodes: UiNode[]): string[] {
  return texts(nodes.filter((n) => !n.cls.endsWith('EditText'))).filter((t) => !DEV_OVERLAY.test(t.trim()));
}

/** HARNESS (recorder): an attachment chip in the composer row: "Uploading...", a file name, or an image just above the text field. */
function attachmentShown(nodes: UiNode[], pick: string): boolean {
  const input = nodes.find((n) => n.cls.endsWith('EditText'));
  if (!input) return false;
  const top = input.bounds[1], band = Math.max(80, Math.round(deviceSize(nodes).h * 0.15));
  return nodes.some((n) => {
    const above = n.bounds[3] <= top + 4 && n.bounds[3] >= top - band && n.bounds[2] > n.bounds[0];
    if (!above) return false;
    const t = (n.text || n.desc).trim();
    return /image/i.test(n.cls) || t === 'Uploading...' || (!!t && t.toLowerCase() === pick.toLowerCase());
  });
}
/** Compact dump of the lower part of the screen (class, bounds, text), for the take's log. */
function bottomNodes(nodes: UiNode[]): string[] {
  const h = deviceSize(nodes).h;
  return nodes.filter((n) => n.bounds[1] >= h * 0.6 && n.bounds[2] > n.bounds[0])
    .map((n) => `${n.cls.split('.').pop()}[${n.bounds.join(',')}]${n.text || n.desc ? ` "${(n.text || n.desc).slice(0, 40)}"` : ''}`).slice(0, 30);
}

/**
 * HARNESS (recorder): where to tap a button so the dev LogBox toast's container doesn't take the tap. Run 47359588563
 * (2026-12-04, Multimodal): the debug app lost Metro while the system picker was open ("Cannot connect to Metro"), so a
 * yellow LogBox warning toast came back with the app. Its container (RN 0.88 `LogBoxNotificationContainer`, a
 * `SafeAreaView` styled `pointerEvents: 'box-none'`) is a native `ReactSafeAreaView` on Android, a plain ViewGroup that
 * isn't a `ReactPointerEventsView`, so `TouchTargetHelper` treats it as `auto` and it becomes the JS touch target over
 * its whole box (y 519-620 on CI's 320x640 screen). The doc's Send `Pressable` sat inside that box: every tap was
 * swallowed (the EditText still focused, it gets native touch dispatch). The toast is left on screen as it is; the tap
 * goes to a strip of the button the container doesn't cover. Returns null when nothing overlaps (tap the center).
 */
const LOGBOX_TOAST = /^(!, )?Open debugger to view (warnings|errors)\.?$/i;
export function tapPointClearOfLogBox(nodes: UiNode[], btn: UiNode): { at: [number, number]; box: UiNode['bounds'] } | null {
  const toast = nodes.find((n) => LOGBOX_TOAST.test((n.desc || n.text).trim()));
  if (!toast) return null;
  const w = deviceSize(nodes).w;
  const [tx1, ty1, tx2, ty2] = toast.bounds;
  // The container: the largest box around the toast that is not a full-width app view.
  const boxes = nodes.map((n) => n.bounds).filter(([x1, y1, x2, y2]) =>
    x1 <= tx1 && y1 <= ty1 && x2 >= tx2 && y2 >= ty2 && !(x1 <= 0 && x2 >= w));
  const box = boxes.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]))[0] ?? toast.bounds;
  const [bx1, by1, bx2, by2] = btn.bounds;
  const [cx, cy] = center(btn);
  const inside = (x: number, y: number) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
  if (!inside(cx, cy)) return null;
  const mid = (a: number, b: number) => Math.round((a + b) / 2);
  // Strips of the button outside the box, 1 px in from both edges: below, right, above, left.
  const strips: [number, number][] = [];
  if (by2 - 1 > box[3] + 1) strips.push([cx, mid(box[3] + 1, by2 - 1)]);
  if (bx2 - 1 > box[2] + 1) strips.push([mid(box[2] + 1, bx2 - 1), cy]);
  if (by1 + 1 < box[1] - 1) strips.push([cx, mid(by1 + 1, box[1] - 1)]);
  if (bx1 + 1 < box[0] - 1) strips.push([mid(bx1 + 1, box[0] - 1), cy]);
  return strips.length ? { at: strips[0], box } : null;
}

/**
 * HARNESS (recorder): the dev build's "Fast Refresh disconnected. Reload app to reconnect. [Dismiss ×]" banner. Run
 * 47365886912 (2026-12-04, Multimodal): Metro dropped while the system picker was open and the banner came back over
 * the top of the chat, half-hiding the agent's reply. It is the debug build's own Metro notice (RN DevLoadingView),
 * not the page's code, so its own Dismiss button is tapped. The LogBox warning toast is left alone. The banner is a
 * PopupWindow: when uiautomator's dump doesn't include it, its window frame comes from `dumpsys window` and the tap
 * goes to the Dismiss button's spot on its right side. Returns true when a tap was made.
 */
const FAST_REFRESH = /^Fast Refresh disconnected/i;
function fastRefreshPopup(): [number, number, number, number] | null {
  let out = '';
  try { out = sh('dumpsys window windows'); } catch { return null; }
  const blocks = out.split(/\n(?=\s*Window #\d+)/);
  for (const b of blocks) {
    if (!/PopupWindow/.test(b.split('\n')[0] ?? '') || !/com\.mycopilotapp/.test(b)) continue;
    if (/mHasSurface=false|isOnScreen=false|mViewVisibility=0x8/.test(b)) continue;
    const m = b.match(/\bframe=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/i);
    if (m) return [+m[1], +m[2], +m[3], +m[4]];
  }
  return null;
}
export function fastRefreshDismissNode(nodes: UiNode[]): UiNode | undefined {
  const banner = nodes.find((n) => FAST_REFRESH.test((n.text || n.desc).trim()));
  if (!banner) return undefined;
  const [, by1, , by2] = banner.bounds;
  // The Dismiss button sits beside the message on the same row (or a parent of the message spans both).
  return nodes.find((n) => /^Dismiss\b/i.test((n.text || n.desc).trim()) && n.bounds[2] > n.bounds[0]
    && n.bounds[3] >= by1 - 30 && n.bounds[1] <= by2 + 30);
}
async function dismissFastRefreshBanner(page: Page | null, when: string): Promise<boolean> {
  const nodes = dump().nodes;
  const { w, h } = deviceSize(nodes);
  const btn = fastRefreshDismissNode(nodes);
  if (btn) {
    await tapNode(page, btn, 'Dismiss (Fast Refresh banner)', w, h);
    log(`Fast Refresh banner ${when}`, `dismissed (button ${btn.bounds.join(',')})`);
    await sleep(1200);
    return true;
  }
  if (nodes.some((n) => FAST_REFRESH.test((n.text || n.desc).trim()))) {
    log(`Fast Refresh banner ${when}`, 'banner text without a Dismiss node');
    return false;
  }
  const f = fastRefreshPopup();
  // Only a banner-shaped popup at the top of the screen (the picker and other popups are left alone).
  if (!f || f[1] > h * 0.25 || f[3] - f[1] <= 0 || f[3] - f[1] > h * 0.2 || f[2] - f[0] < w * 0.8) return false;
  const at: [number, number] = [Math.round(f[0] + (f[2] - f[0]) * 0.835), Math.round((f[1] + f[3]) / 2)];
  await tapNode(page, { cls: '', text: 'Dismiss', desc: '', bounds: f } as UiNode, 'Dismiss (Fast Refresh banner)', w, h, at);
  log(`Fast Refresh banner ${when}`, `dismissed (popup ${f.join(',')}, tap ${at.join(',')})`);
  await sleep(1200);
  return true;
}
/**
 * HARNESS (recorder): after the banner is gone, make sure the agent's reply is on screen in full: when a new text
 * node is cut off at the top edge or runs below the composer, the chat is scrolled (up to twice) to show it.
 */
async function revealReply(baseline: string[], prompt: string | undefined): Promise<void> {
  for (let k = 0; k < 2; k++) {
    const nodes = dump().nodes;
    const { w, h } = deviceSize(nodes);
    const input = nodes.filter((n) => n.cls.endsWith('EditText')).pop(); // the composer is the last field (agent-readonly has a name field on top)
    const bottom = input ? input.bounds[1] : h;
    const fresh = nodes.filter((n) => !n.cls.endsWith('EditText') && n.bounds[2] > n.bounds[0]
      && !!n.text && !DEV_OVERLAY.test(n.text.trim()) && !baseline.includes(n.text) && n.text !== prompt
      && !/^(Send|↑|Stop|Replying\.\.\.)$/.test(n.text)); // the composer's own buttons, as in the reply check
    const above = fresh.find((n) => n.bounds[1] <= 0); // uiautomator clips bounds to the screen: top 0 = cut off above
    const below = !above && fresh.find((n) => n.bounds[3] > bottom + 2);
    if (!above && !below) { if (k) log('reply on screen after scroll'); return; }
    const x = Math.round(w / 2);
    const [y1, y2] = above ? [Math.round(h * 0.3), Math.round(h * 0.6)] : [Math.round(h * 0.6), Math.round(h * 0.3)];
    sh(`input swipe ${x} ${y1} ${x} ${y2} 600`);
    log('swipe', `reveal reply (${above ? 'clipped at the top' : 'below the composer'}, node ${((above || below) as UiNode).bounds.join(',')})`);
    await sleep(1500);
  }
}

/** Probe only (PROBE_SHOT_DIR set by tools/probe-android.mts): a device screenshot and the node list at a step. */
function shot(name: string, nodes?: UiNode[]): void {
  const dir = process.env.PROBE_SHOT_DIR;
  if (!dir) return;
  try { writeFileSync(join(dir, `${name}.png`), screencap()); } catch {}
  if (nodes) try { writeFileSync(join(dir, `${name}.nodes.json`), JSON.stringify(nodes, null, 1)); } catch {}
}

/**
 * React Native's LogBox warning toast ("Open debugger to view warnings.", here the dev client's own "Cannot
 * connect to Metro" notice; an error toast is never closed) sits over the bottom of the screen and its wrapper takes the taps meant for a
 * composer at the bottom edge. Close it with its x, as a person would.
 */
async function dismissWarningToast(): Promise<void> {
  const toast = dump().nodes.find((n) => n.cls.endsWith('ViewGroup') && /open debugger to view warnings/i.test(n.desc || n.text));
  if (!toast) return;
  const [x1, y1, x2, y2] = toast.bounds;
  tapXY(x2 - 22, Math.round((y1 + y2) / 2)); log('tap', 'close the warning toast');
  await sleep(1000);
}

const METRO_DOWN = /cannot connect to metro|disconnected from metro|fast refresh disconnected|unable to load script|development server returned response error/i;

function findText(nodes: UiNode[], label: string): UiNode | undefined {
  const l = label.trim().toLowerCase();
  return byLabel(nodes, label) ?? nodes.find((n) => (n.text || n.desc).toLowerCase().includes(l) && n.bounds[2] > n.bounds[0]);
}
async function waitForText(label: string, timeoutS: number): Promise<UiNode | undefined> {
  const end = Date.now() + timeoutS * 1000;
  for (;;) {
    const n = findText(dump().nodes, label);
    if (n || Date.now() > end) return n;
    await sleep(1500);
  }
}
/** Device size as uiautomator sees it (bounds and screenshots use the same pixels). */
function deviceSize(nodes: UiNode[]): { w: number; h: number } {
  const root = nodes[0]?.bounds;
  return root && root[2] > 0 ? { w: root[2], h: root[3] } : { w: 1080, h: 2400 };
}
function toDevicePx(v: [number, number, number, number]): [number, number, number, number] {
  if (v.some((x) => x > 1)) return v;
  const { w, h } = deviceSize(dump().nodes);
  return [Math.round(v[0] * w), Math.round(v[1] * h), Math.round(v[2] * w), Math.round(v[3] * h)];
}

/** Device pixel -> viewport point on the mirrored screen (<img id="screen">, object-fit: contain). */
async function toViewport(page: Page, x: number, y: number, devW: number, devH: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate(([dx, dy, dw, dh]) => {
    const img = document.getElementById('screen') as HTMLImageElement | null;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    const s = Math.min(r.width / dw, r.height / dh);
    const ox = r.left + (r.width - dw * s) / 2, oy = r.top + (r.height - dh * s) / 2;
    return { x: ox + dx * s, y: oy + dy * s };
  }, [x, y, devW, devH]).catch(() => null);
}

/** Glide to a node on the mirrored screen and click (visual only, takes only), then tap it on the device. */
async function tapNode(page: Page | null, node: UiNode, what: string, devW: number, devH: number, at?: [number, number]): Promise<void> {
  const [x, y] = at ?? center(node);
  if (page) {
    if (isFlowV2()) await voiceGate('click'); // v2: a voiced tap (VOICE §5d `click` line) waits for the line before it
    mark('click', what);
    const pt = await toViewport(page, x, y, devW, devH);
    if (pt) { await humanGlide(page, pt.x, pt.y, 22); await humanClick(page); }
  }
  tapXY(x, y);
  log('tap', `${what} (${x},${y})`);
}

async function runStep(page: Page | null, step: ThenStep, ctx: ActionContext, pageId = ''): Promise<void> {
  if (step.attach) await attachFile(page, step.attach, ctx, pageId);
  if (step.waitfor) {
    const n = await waitForText(step.waitfor, step.timeout ?? 60);
    log('waitfor', `${step.waitfor}: ${n ? 'ok' : 'timeout'}`);
    if (!n) (step.required ? ctx.fail : ctx.warn)(`"${step.waitfor}" never showed up on screen`);
  }
  if (step.tap) {
    const n = await waitForText(step.tap, step.timeout ?? 10);
    if (n) {
      // HARNESS (recorder): the Attach button can sit under the LogBox toast's container, which swallows the tap
      // (heap-ntg4 run 49157463566 and heap-asp4 run 48270669438: the picker never opened); tap the strip of the
      // button the container doesn't cover, as for Send.
      const nodes = dump().nodes, d = deviceSize(nodes), clear = tapPointClearOfLogBox(nodes, n);
      if (clear) log(`LogBox toast container over "${step.tap}"`, `tap outside it at ${clear.at.join(',')} (box ${clear.box.join(',')})`);
      await tapNode(page, n, step.tap, d.w, d.h, clear?.at);
    }
    else ctx.warn(`No "${step.tap}" on screen to tap`);
    await sleep(1500);
  }
  if (step.hideKeyboard && /mInputShown=true/.test(sh('dumpsys input_method'))) { sh('input keyevent 4'); log('key', 'back (hide keyboard)'); await sleep(1000); }
  if (step.swipe) { const [a, b, c, d] = toDevicePx(step.swipe); sh(`input swipe ${a} ${b} ${c} ${d} 600`); log('swipe', `${a},${b},${c},${d}`); await sleep(1500); }
  if (step.revealInput) {
    for (let i = 0; i < step.revealInput && !dump().nodes.some((n) => n.cls.endsWith('EditText')); i++) {
      const [a, b, c, d] = toDevicePx([0.5, 0.8, 0.5, 0.15]);
      sh(`input swipe ${a} ${b} ${c} ${d} 600`); log('swipe', `reveal input ${i + 1}`); await sleep(2500);
    }
  }
  if (step.tapStrike) {
    // HARNESS (recorder): run 47785295035 (2026-12-07, rendering-in-app): the tap on "Build a prototype" never
    // toggled the task, so the take asked the agent about a board nobody changed. Check the strike-through on
    // screen after each tap; the state is read before every retry so a late toggle is never undone.
    // HARNESS (recorder): runs 48035702277 / 48046840022 (2026-12-08, v2): a retry tap took the next `click` line
    // (click#2) and left the chat-sheet wait silent. v2: only the first tap is voiced and marked; retries tap silently.
    // HARNESS (recorder): run 49157484586 (2026-12-14, rendering-in-app, the shard's first take right after the app's
    // cold start): three taps at (160,97) left the board unchanged, while heap-dpg4 run 49157480476 (same TaskBoard.tsx,
    // same @copilotkit/react-native 1.92.1, same tap point) struck the task through on its first tap. When all taps
    // fail, the page is reopened once (fresh app) and tapped again, silently; a page that can't toggle still fails.
    let ok = false;
    for (let round = 0; round < (pageId ? 2 : 1) && !ok; round++) {
      if (round) {
        log('board unchanged after 3 taps', `reopen ${pageId} and tap again`);
        sh('input keyevent 3'); await sleep(1000); openDeepLink(pageId);
        if (!(await waitForText(step.tapStrike, 90))) break;
        await sleep(5000);
      }
      for (let k = 0; k < 3 && !ok; k++) {
        const n = await waitForText(step.tapStrike, step.timeout ?? 10);
        if (!n) break;
        if ((round || k > 0) && isStruckThrough(n.bounds)) { ok = true; break; }
        const d = deviceSize(dump().nodes);
        if ((round || k > 0) && (round || isFlowV2())) { tapXY(...center(n)); log('tap', `${step.tapStrike} (retry ${round * 3 + k}, unvoiced)`); }
        else await tapNode(page, n, step.tapStrike, d.w, d.h);
        await sleep(2500);
        const after = findText(dump().nodes, step.tapStrike);
        ok = !!after && isStruckThrough(after.bounds) === true;
        log('strike-through check', `${step.tapStrike}: ${ok ? 'struck through' : 'not struck through'} (round ${round + 1}, try ${k + 1})`);
      }
    }
    if (!ok) ctx.fail(`Harness: the tap on "${step.tapStrike}" never showed it struck through (the page's toggle didn't register); retake`);
  }
  if (step.dragUp) {
    // HARNESS (recorder): run 47781123475 (2026-12-07, rendering-in-app): after the Back key and Send, the chat
    // modal dropped to a short panel and the reply area was off screen. Drag the sheet up by its header.
    const n = findText(dump().nodes, step.dragUp);
    if (n) {
      const d = deviceSize(dump().nodes);
      const [x, y] = center(n);
      if (y > d.h * 0.3) {
        sh(`input swipe ${x} ${y} ${x} ${Math.round(d.h * 0.12)} 700`);
        log('swipe', `drag the sheet up by "${step.dragUp}" (${y} -> ${Math.round(d.h * 0.12)})`);
        await sleep(1500);
      } else log('sheet already up', `"${step.dragUp}" at y ${y}`);
    } else log('no sheet header to drag', step.dragUp);
  }
  if (step.waitMatch) {
    const re = new RegExp(step.waitMatch, 'i'), end = Date.now() + (step.timeout ?? 60) * 1000;
    let hit: string | undefined;
    while (!(hit = replyTexts(dump().nodes).find((t) => re.test(t.trim()))) && Date.now() < end) await sleep(1500);
    log('waitMatch', hit ? hit.slice(0, 200) : `timeout: ${step.waitMatch}`);
    void checkpoint('screen-text', `a screen text matching /${step.waitMatch}/`, () => hit ?? null);
    if (!hit) (step.required ? ctx.fail : ctx.warn)(`No text matching /${step.waitMatch}/ showed up on screen`);
  }
  if (step.setText) await setFieldText(page, step.setText, ctx);
  if (step.ask) await askAgain(page, step.ask, ctx);
  if (step.wait) await sleep(step.wait * 1000);
}

/** A person editing a field of the app (e.g. the name on Agent Read-Only Context): tap it, clear it, type the new text. */
async function setFieldText(page: Page | null, s: NonNullable<ThenStep['setText']>, ctx: ActionContext): Promise<void> {
  const nodes = dump().nodes, { w, h } = deviceSize(nodes);
  const field = nodes.find((n) => n.cls.endsWith('EditText') && n.text === s.from);
  if (!field) { ctx.fail(`Harness: no text field holding "${s.from}" on screen`); return; }
  await tapNode(page, field, `field "${s.from}"`, w, h);
  await sleep(800);
  sh('input keyevent 123'); // cursor to the end
  sh(`input keyevent ${Array(s.from.length + 2).fill('67').join(' ')}`); // backspace over the old text
  await sleep(800);
  if (page) mark('action', `type: ${s.to}`);
  inputText(s.to);
  const shown = await waitForText(s.shows, 15);
  log(`app shows "${s.shows}"`, shown ? 'ok' : 'timeout');
  if (!shown) ctx.fail(`Harness: the app never showed "${s.shows}" after the edit`);
}

/** The second message of a page whose promise needs one. Sent once: Send is tapped again only while the text is still in the composer. */
async function askAgain(page: Page | null, a: NonNullable<ThenStep['ask']>, ctx: ActionContext): Promise<void> {
  const prompt = typedPrompt(a.prompt);
  const composer = (nodes: UiNode[]): UiNode | undefined => nodes.filter((n) => n.cls.endsWith('EditText')).pop();
  const hideKeyboard = async (): Promise<void> => {
    if (/mInputShown=true/.test(sh('dumpsys input_method'))) { sh('input keyevent 4'); log('key', 'back (hide keyboard)'); await sleep(1200); }
  };
  await hideKeyboard();
  await dismissWarningToast(); // only with the keyboard down: its x sits over the keyboard's backspace
  let nodes = dump().nodes;
  const { w, h } = deviceSize(nodes), input = composer(nodes);
  if (!input) { ctx.fail('Harness: no composer for the second message'); return; }
  await tapNode(page, input, 'composer', w, h, tapPointClearOfLogBox(nodes, input)?.at);
  await sleep(1000);
  if (page) mark('action', `type: ${prompt}`);
  await pastePrompt(prompt);
  await sleep(700);
  await hideKeyboard();
  await dismissWarningToast();
  nodes = dump().nodes;
  const typed = (n: UiNode | undefined): boolean => n?.text.trim().toLowerCase() === prompt.toLowerCase();
  if (!typed(composer(nodes))) { ctx.fail(`Harness: the second message was not typed into the composer (it holds "${composer(nodes)?.text ?? ''}")`); return; }
  const before = replyTexts(nodes);
  for (let k = 0; k < 2; k++) {
    const btn = byLabel(nodes, 'Send') ?? byLabel(nodes, '↑');
    if (!btn) { ctx.fail('Harness: no Send button for the second message'); return; }
    await tapNode(page, btn, 'send (second message)', w, h, tapPointClearOfLogBox(nodes, btn)?.at);
    await sleep(2000);
    nodes = dump().nodes;
    if (!typed(composer(nodes))) break;
    if (k) { ctx.fail('Harness: the Send tap for the second message never went through'); return; }
  }
  // The answer streams in: poll until a new text holds the expected word, or the timeout.
  const until = Date.now() + (a.timeout ?? 60) * 1000;
  let fresh: string[] = [], hit: string | undefined;
  for (;;) {
    fresh = replyTexts(dump().nodes).filter((t) => !before.includes(t) && t.trim().toLowerCase() !== prompt.toLowerCase());
    hit = fresh.find((t) => t.toLowerCase().includes(a.expect.toLowerCase()));
    if (hit || Date.now() > until) break;
    await sleep(1500);
  }
  void checkpoint('second-reply', `a new answer with "${a.expect}"`, () => hit ?? null);
  if (hit) { if (page) mark('result', 'second answer'); return; }
  if (fresh.length) ctx.warn(`The second answer never showed "${a.expect}" (new on screen: ${fresh.join(' | ').slice(0, 200)})`);
  else ctx.fail('The agent never answered the second message');
}

/**
 * HARNESS (recorder): the Attach -> system picker -> chip round trip, ported from heap-asp4. Run 49157484586
 * (2026-12-14, Multimodal): the picker opened without the photo (only ui.xml and warm.xml) and the take sat on it
 * for 3 minutes. The chip is checked before going on; without one the page is reopened (fresh app, Metro
 * reconnects) and the pick is done once more. When the photo never shows in the picker, Back closes the picker.
 * The lower screen is logged after every pick so the next run shows what was there.
 */
async function attachFile(page: Page | null, a: NonNullable<ThenStep['attach']>, ctx: ActionContext, pageId: string): Promise<void> {
  const tries = 1 + (a.retries ?? 1);
  for (let i = 0; i < tries; i++) {
    if (i) {
      log('no attachment chip after the pick', `reopen page, pick again (${i}/${tries - 1})`);
      if (pageId) { sh('input keyevent 3'); await sleep(1000); openDeepLink(pageId); }
      if (!(await waitForText(a.open, 90))) { ctx.warn(`No "${a.open}" after reopening the page`); return; }
      await sleep(3000);
    }
    await runStep(page, { tap: a.open }, ctx);
    if (!(await waitForText(a.pick, 20))) {
      log(`picker ${i + 1}: no "${a.pick}"`, texts(dump().nodes).slice(0, 20).join(' | '));
      ctx.warn(`"${a.pick}" never showed in the picker`);
      // close the picker; when it never opened (the page's own Attach still on screen), Back would leave the app
      if (!findText(dump().nodes, a.open)) { sh('input keyevent 4'); await sleep(1500); }
      continue;
    }
    await runStep(page, { tap: a.pick }, ctx);
    const until = Date.now() + (a.settle ?? 20) * 1000;
    let nodes = dump().nodes, ok = attachmentShown(nodes, a.pick);
    while (!ok && Date.now() < until) { await sleep(2000); nodes = dump().nodes; ok = attachmentShown(nodes, a.pick); }
    log(`after pick ${i + 1}`, `${ok ? 'attachment shown' : 'no attachment'}: ${bottomNodes(nodes).join(' ; ')}`);
    // HARNESS (recorder): back from the picker, the dev build's Fast Refresh banner may sit over the chat; tap its own Dismiss.
    if (ok) { await dismissFastRefreshBanner(page, 'after the pick'); return; }
  }
  ctx.warn(`No attachment chip after ${tries} pick(s) (harness trouble, see the "after pick" log lines)`);
}

/** tools/probe-prompts.json, read per take so edits apply without a restart. */
export function promptFor(root: string, config: Pick<PageRecordConfig, 'id' | 'prompt' | 'exactPrompt'>): PromptCfg {
  const file = join(root, 'tools', 'probe-prompts.json');
  let all: Record<string, PromptCfg> = {};
  try { if (existsSync(file)) all = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const p = all[config.id] ?? {};
  return { ...p, prompt: p.prompt ? typedPrompt(p.prompt, config) : config.prompt, tap: p.tap ?? '↑' };
}

/**
 * AUTORECORDER §1: on the emulator the prompt is pasted in one go (a single adb `input text`).
 * ANDROID_TYPE=human types it a few characters at a time instead.
 */
export async function pastePrompt(prompt: string): Promise<void> {
  if (process.env.ANDROID_TYPE === 'human') {
    for (let i = 0; i < prompt.length;) {
      const n = 1 + Math.floor(Math.random() * 3);
      inputText(prompt.slice(i, i + n));
      i += n;
      await sleep(60 + Math.random() * 120);
    }
    return;
  }
  await sleep(300 + Math.random() * 300);
  inputText(prompt);
  await sleep(400);
}

export type AndroidOutcome = { texts: string[]; fresh: string[]; redbox: string[]; alive: boolean; sent: boolean };

async function reopen(page: Page | null, id: string, cfg: PromptCfg, ctx: ActionContext): Promise<void> {
  openDeepLink(id);
  await sleep(10000);
  for (const step of cfg.before ?? []) await runStep(page, step, ctx, id);
}

let prepared: string | null = null;
const LOADING = /^(Downloading|Loading from|Bundling)/i;

/**
 * Called by the recorder when a take starts, while the doc and IDE are on screen: cold-starts the app on
 * this page and waits until the debug build has loaded its JS bundle, so the demo opens on the loaded page
 * instead of the "Downloading x%" banner. The take's own action skips the deep link when this ran.
 */
export async function prepareDemo(config: Pick<PageRecordConfig, 'id'>, root: string): Promise<void> {
  prepared = null;
  await withDeviceLock(root, async () => {
    sh('input keyevent 3'); await sleep(1000);
    openDeepLink(config.id);
    log('deeplink (before the demo)', `copilotqa://page/${config.id}`);
    const until = Date.now() + 150_000;
    let seen = 0;
    while (Date.now() < until) {
      await sleep(2000);
      const t = texts(dump().nodes);
      if (t.some((x) => LOADING.test(x) || METRO_DOWN.test(x))) { seen = 0; continue; }
      if (t.length >= 2 && ++seen >= 2) break; // two quiet dumps in a row with the page on screen
    }
    prepared = config.id;
  });
}

/**
 * The Android take: deep link, prompt, send, settle, optional follow-up steps. `page` is the recorder's
 * browser page (cursor on the mirror) or null (probe). The device lock is held for the whole demo.
 */
export async function runAndroidChat(page: Page | null, config: Pick<PageRecordConfig, 'id' | 'prompt' | 'exactPrompt'>, root: string, ctx: ActionContext): Promise<AndroidOutcome> {
  return withDeviceLock(root, async () => {
    const cfg = promptFor(root, config);
    const timeoutMs = (cfg.timeout ?? 120) * 1000;
    const settleMs = (cfg.settle ?? 12) * 1000;

    // Home screen first, so the previous page's screen isn't on camera while the deep link loads.
    if (page && prepared === config.id) {
      log('page already open', config.id); // loaded off camera by prepareDemo
    } else {
      sh('input keyevent 3'); await sleep(1500);
      openDeepLink(config.id);
      log('deeplink', `copilotqa://page/${config.id}`);
      await sleep(6000);
    }
    prepared = null;
    for (const step of cfg.before ?? []) await runStep(page, step, ctx, config.id);

    let screen = dump();
    // The dev build can miss Metro on the first load, or get a 500 while Metro indexes new modules: reopen.
    for (let r = 0; r < 3 && texts(screen.nodes).some((t) => METRO_DOWN.test(t)); r++) {
      log('metro not reachable or bundle failed, reopening', `retry ${r + 1}`);
      await sleep(8000);
      await reopen(page, config.id, cfg, ctx);
      screen = dump();
    }
    // The dev build loads its JS bundle from Metro first: wait for the composer.
    if (cfg.prompt && !cfg.noInput) {
      const until = Date.now() + 90_000;
      while (!screen.nodes.some((n) => n.cls.endsWith('EditText')) && Date.now() < until) {
        await sleep(2000);
        screen = dump();
        if (texts(screen.nodes).some((t) => METRO_DOWN.test(t))) { await reopen(page, config.id, cfg, ctx); screen = dump(); }
      }
      // The Metro banner can also come up only after the composer did (the dev client lost Metro while the
      // page loaded): settle a few seconds, then restart the app on the page and wait again, up to 2 times.
      for (let r = 0; r < 2; r++) {
        await sleep(4000);
        screen = dump();
        if (!texts(screen.nodes).some((t) => METRO_DOWN.test(t))) break;
        log('metro disconnected after load, restarting the app on the page', `retry ${r + 1}`);
        await reopen(page, config.id, cfg, ctx);
        screen = dump();
        const until2 = Date.now() + 90_000;
        while (!screen.nodes.some((n) => n.cls.endsWith('EditText')) && Date.now() < until2) { await sleep(2000); screen = dump(); }
      }
    }
    const t0 = Date.now(); // the reply timeout starts once the page is up
    const { w, h } = deviceSize(screen.nodes);
    let sent = false;
    let baseline: string[] = [];
    let sentMarkAt = 0; // takes only: when the `sent` mark fired (VOICE §4)

    if (cfg.prompt && !cfg.noInput) {
      const inputs = screen.nodes.filter((n) => n.cls.endsWith('EditText'));
      const input = cfg.input === 'last' ? inputs[inputs.length - 1] : inputs[0];
      if (!input) {
        ctx.fail(`No text input on the app screen (saw: ${texts(screen.nodes).slice(0, 8).join(' | ').slice(0, 200)})`);
      } else {
        await tapNode(page, input, 'composer', w, h);
        await sleep(600);
        if (page) { await voiceGate('action'); mark('action', `type: ${cfg.prompt}`); }
        await pastePrompt(cfg.prompt);
        await sleep(700);
        if (cfg.hideKeyboardBeforeSend && /mInputShown=true/.test(sh('dumpsys input_method'))) {
          sh('input keyevent 4'); log('key', 'back (hide keyboard before send)'); await sleep(1200);
        }
        await dismissWarningToast();
        screen = dump();
        const label = cfg.tap!;
        const btn = byLabel(screen.nodes, label) ?? byLabel(screen.nodes, label === 'Send' ? '↑' : 'Send');
        // A fast reply can land within the wait below. Composer and dev overlay texts are left out (replyTexts),
        // so the cleared composer's placeholder never reads as a reply.
        baseline = replyTexts(screen.nodes);
        shot('pre-send', screen.nodes);
        const clear = btn ? tapPointClearOfLogBox(screen.nodes, btn) : null;
        if (btn && clear) log('LogBox toast container over the send button, tap outside it', `box ${clear.box.join(',')} button ${btn.bounds.join(',')} at ${clear.at.join(',')}`);
        if (btn) await tapNode(page, btn, `send (${label})`, w, h, clear?.at);
        else { sh('input keyevent 66'); log('key', 'enter (no send button)'); }
        sent = true;
        if (page) { await voiceGate('sent'); mark('sent'); sentMarkAt = Date.now(); }
        await sleep(2000);
        for (const step of cfg.afterSend ?? []) await runStep(page, step, ctx);
        shot('post-send', dump().nodes);
        // The prompt still in the composer: the tap missed (a composer at the bottom edge): tap its upper part.
        for (let k = 0; k < 3; k++) {
          const now = dump().nodes;
          const b2 = byLabel(now, label);
          if (!b2 || !now.some((n) => n.cls.endsWith('EditText') && n.text === cfg.prompt)) break;
          const c2 = tapPointClearOfLogBox(now, b2); // HARNESS: stay off the LogBox container (see tapPointClearOfLogBox)
          const [x, y] = c2?.at ?? [Math.round((b2.bounds[0] + b2.bounds[2]) / 2), b2.bounds[1] + Math.max(2, Math.round((b2.bounds[3] - b2.bounds[1]) / 4))];
          tapXY(x, y); log('tap', `send again (${label})`);
          await sleep(3000);
        }
      }
    } else if (cfg.tap && cfg.noInput) {
      baseline = replyTexts(screen.nodes);
      const btn = byLabel(screen.nodes, cfg.tap) ?? (await waitForText(cfg.tap, 90));
      if (btn) {
        await tapNode(page, btn, cfg.tap, w, h); sent = true;
        if (page) { await voiceGate('sent'); mark('sent'); sentMarkAt = Date.now(); }
      }
      else ctx.fail(`No "${cfg.tap}" button on screen`);
    }

    // HARNESS (recorder): poll the screen with short gaps (one uiautomator dump is ~1-2 s on CI) so a reply is seen
    // within ~2-3 s of showing up (heap-asp4 run 47374899806: the old 3 s poll took the settle baseline after the
    // reply landed, so `waiting` played over the visible reply and `result` came only after the settle). VOICE §4's
    // `result` is marked as soon as a fresh reply (replyTexts: no composer/placeholder, no dev overlay, not the prompt,
    // not in the pre-send baseline) is first seen; `waiting` only while no reply has been seen; the settle (streaming
    // end), banner dismissal and reveal come after the mark.
    const freshOf = (nodes: UiNode[]): string[] =>
      replyTexts(nodes).filter((t) => !baseline.includes(t) && t !== cfg.prompt && !/^(Send|↑|Stop|Replying\.\.\.)$/.test(t));
    const freshReply = (nodes: UiNode[]): boolean => sent && freshOf(nodes).length > 0;
    let nodesNow = dump().nodes;
    let last = JSON.stringify(texts(nodesNow)), stableSince = Date.now();
    let waitingMarked = false, resultMarked = false, replySeenAt = 0;
    const onReply = async (): Promise<void> => {
      if (replySeenAt) return;
      replySeenAt = Date.now();
      log('reply first seen on screen', sentMarkAt ? `${replySeenAt - sentMarkAt} ms after the send mark` : '');
      if (page && sentMarkAt) { await voiceGate('result'); mark('result'); resultMarked = true; }
    };
    if (freshReply(nodesNow)) await onReply();
    while (Date.now() - t0 < timeoutMs) {
      // VOICE §4: one `waiting` mark ~8 s after the send, only while no reply has been seen. The gate can wait for
      // the `sent` line; the screen is checked again after it so `waiting` never plays over a visible reply.
      if (page && sentMarkAt && !replySeenAt && !waitingMarked && Date.now() - sentMarkAt >= (isFlowV2() ? V2_TIMING.waitingAfterMs : 8000)) {
        waitingMarked = true;
        await voiceGate('waiting');
        nodesNow = dump().nodes;
        if (freshReply(nodesNow)) await onReply();
        else mark('waiting');
      } else {
        await sleep(replySeenAt ? 1500 : 400);
        nodesNow = dump().nodes;
        if (freshReply(nodesNow)) await onReply();
      }
      const now = JSON.stringify(texts(nodesNow));
      if (now !== last) { last = now; stableSince = Date.now(); }
      // v2 (AUTORECORDER §2c): once a reply is on screen it only has to stay still ~3.5 s, and polling goes on
      // while the `result` line plays (a late crash still counts), stopping ~3 s before the line ends.
      else if (page && isFlowV2() && replySeenAt) {
        if (Date.now() - stableSince >= V2_TIMING.rnSettleMs && voiceHoldMs('result') < 3000) break;
      }
      // Settle: visible text stops changing for settleMs (after a reply: until streaming ends), or the timeout.
      else if (Date.now() - stableSince >= settleMs) break;
    }
    // HARNESS (recorder): the Fast Refresh banner can come back while the reply streams; dismiss it and make sure
    // the reply is fully on screen (dismissFastRefreshBanner, revealReply).
    if (sent) { await dismissFastRefreshBanner(page, 'after the reply'); await revealReply(baseline, cfg.prompt); }
    // VOICE §4: no reply seen before the screen settled or the timeout ran out: the `result` line is judged here.
    if (page && sentMarkAt && !resultMarked) { await voiceGate('result'); mark('result'); }

    // HARNESS (recorder): follow-up steps are skipped when nothing new came after the prompt, so a failed take
    // doesn't sit on a still screen for minutes waiting for a card that never comes.
    const repliedYet = !sent || !!cfg.sameScreenAtEnd || freshReply(dump().nodes);
    if (cfg.then?.length && !repliedYet) log('no reply after the prompt', 'skip then-steps');
    else for (const step of cfg.then ?? []) await runStep(page, step, ctx);

    if (sent && await dismissFastRefreshBanner(page, 'before the final check')) await revealReply(baseline, cfg.prompt);
    const finalNodes = dump().nodes;
    const finalTexts = texts(finalNodes);
    const alive = appAlive();
    const red = finalTexts.filter(isRedbox);
    // The device's logcat for the take goes to <repo>/logs, so the failure terminal can show it.
    if (page) {
      try {
        const logs = join(root, 'ci-logs');
        mkdirSync(logs, { recursive: true });
        appendFileSync(join(logs, 'android-logcat.log'), `
===== ${new Date().toISOString()} ${config.id} =====
${logcat()}`);
      } catch {}
    }
    const fresh = freshOf(finalNodes);
    // A system dialog from the keyboard ("Allow Gboard to record audio?") means the Send tap landed on the
    // keyboard's mic key, not the app: the prompt was never sent. Harness trouble, never a reply.
    const imeDialog = finalTexts.find((t) => /^Allow .+ to record audio\?$/i.test(t));
    if (imeDialog) {
      ctx.fail(`The Send tap hit the keyboard (system dialog "${imeDialog}"): set hideKeyboardBeforeSend for this page`);
      try { sh('input keyevent 4'); } catch {}
    }

    void checkpoint('app-alive', 'app process still running', () => alive);
    void checkpoint('no-redbox', 'no red box on screen', () => red.length === 0);
    if (!alive) ctx.fail('The app process died during the take');
    if (red.length) { if (page) mark('error', red[0]); ctx.fail(`Red box on screen: ${red.slice(0, 3).join(' | ')}`); }
    if (sent) {
      void checkpoint('reply', 'new text on screen after the prompt', () => fresh.join(' | ').slice(0, 300) || null);
      // HARNESS (recorder): the prompt still in the composer means the Send tap never went through (no request
      // left the app), which is a different verdict from "the agent never replied"; check the take before filing it.
      const stuck = !!cfg.prompt && !cfg.noInput && finalNodes.some((n) => n.cls.endsWith('EditText') && n.text === cfg.prompt);
      if (!fresh.length && !red.length && !imeDialog && !cfg.sameScreenAtEnd) {
        ctx.fail(stuck
          ? 'The Send tap never went through (the prompt is still in the composer, no request was sent)'
          : 'The agent never replied (screen unchanged after sending the prompt)');
      }
    }
    if (cfg.expect && sent && !red.length) {
      const hit = finalTexts.some((t) => t.toLowerCase().includes(cfg.expect!.toLowerCase()));
      void checkpoint(`ui:${config.id}`, `"${cfg.expect}" on screen`, () => hit);
      if (!hit) ctx.fail(`The page's result never showed: no "${cfg.expect}" on screen`);
    }
    // The demo stays up until the `result` line (and its `+` lines) ended, then the take goes on.
    if (page) await sleep(isFlowV2() ? voiceHoldMs('result') : Math.max(1500, voiceHoldMs('result')));
    return { texts: finalTexts, fresh, redbox: red, alive, sent };
  });
}

const TYPING = { charDelayMs: 34, jitter: 0.65, thinkChance: 0.05 };

/** The Notepad note, with timeline marks (the doc highlight runs in the doc step, via core/doc-evidence). */
async function writeFindingNote(page: Page, note: string | undefined, fileName: string): Promise<void> {
  if (!note) return;
  await beforeNotepad(page); // v2 only: a server's error terminal, after `result` and before the note
  await voiceGate('notepad');
  mark('notepad');
  await openNotepad(page, fileName);
  await typeInNotepad(page, humanizeNote(note), TYPING);
  await closeNotepad(page, 4000);
  mark('notepad-closed');
}

export const runAndroidStandard: PageActionHandler = async (page, config, root, ctx) => {
  try {
    await runAndroidChat(page, config, root, ctx);
  } finally {
    if (FINDING_NOTES[config.id] && !KNOWN_ISSUE.has(config.id)) {
      await writeFindingNote(page, FINDING_NOTES[config.id], `finding-${config.id}.txt`);
    }
  }
};

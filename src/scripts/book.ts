// The /book page: shows one night of a session and books it. See
// src/pages/book.astro for when this page is reached.
//
// Server: the app's Supabase project (racket-manager-app,
// supabase/migrations/20261216000001_session_bookings.sql). The night comes
// from session_booking_night_summary, which works signed out; booking,
// cancelling and "I've paid" are RPCs that need a signed-in player. Refusals
// arrive as "CODE: Sentence", and the sentence is what the player sees.
import { createClient, type SupabaseClient, type Session } from '@supabase/supabase-js';

interface Me {
  booking: {
    id: string;
    status: 'booked' | 'waiting' | 'cancelled';
    payment_status: 'unpaid' | 'paid_offline' | 'paid_card' | 'refunded';
    amount: number;
    currency: string;
    is_member: boolean;
    visitor_night_number: number | null;
    over_visitor_limit: boolean;
    player_says_paid_at: string | null;
    cancelled_late: boolean;
    refund_due: boolean;
    waiting_position: number | null;
  } | null;
  member_status: 'member' | 'paused' | 'pending' | 'visitor';
  paused_until: string | null;
  visitor_nights_used: number | null;
  is_participant: boolean;
  can_manage: boolean;
  payment_details: {
    bank_account_name: string | null;
    bank_sort_code: string | null;
    bank_account_number: string | null;
    reference_hint: string | null;
  } | null;
}

interface Night {
  session_id: string;
  occurrence_date: string;
  title: string | null;
  club_id: string | null;
  club_name: string | null;
  venue: { name: string | null; address: string | null } | null;
  end_time: string | null;
  timezone: string | null;
  starts_at: string | null;
  runs_on_date: boolean;
  is_private: boolean;
  requires_approval: boolean;
  enabled: boolean;
  capacity: number | null;
  booked_count: number;
  waiting_count: number;
  visitor_price: number;
  member_price: number;
  currency: string;
  opens_at: string | null;
  cancel_by: string | null;
  cancel_cutoff_hours: number;
  night_cancelled: boolean;
  cancelled_reason: string | null;
  pay_on_night: boolean;
  pay_by_bank: boolean;
  pay_link_url: string | null;
  payment_note: string | null;
  visitor_night_limit: number | null;
  visitor_limit_blocks: boolean;
  paused_can_book_as_visitor: boolean;
  me: Me | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INTENT_KEY = 'nf-book-intent';

declare global {
  interface Window { nfCount?: (name: string) => void }
}

export function initBookingPage(root: HTMLElement): void {
  const params = new URLSearchParams(location.search);
  const sessionId = (params.get('s') || '').toLowerCase();
  const date = params.get('d') || '';
  const invite = (params.get('c') || '').trim().toUpperCase() || null;
  const page = new BookingPage(root, sessionId, date, invite);
  page.start();
}

class BookingPage {
  private readonly el: (id: string) => HTMLElement;
  private db: SupabaseClient | null = null;
  private session: Session | null = null;
  private night: Night | null = null;
  private busy = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly sessionId: string,
    private readonly date: string,
    private readonly invite: string | null,
  ) {
    this.el = (id) => root.querySelector<HTMLElement>('#' + id)!;
  }

  async start(): Promise<void> {
    this.wireAppLinks();
    if (!UUID.test(this.sessionId) || !DATE.test(this.date)) {
      return this.fail("This booking link isn't complete. Ask the host to send it again.");
    }
    const { url, key } = this.root.dataset;
    if (!url || !key) {
      return this.fail('Booking on the web is not available yet. Open the link in the NextFour app.');
    }
    this.db = createClient(url, key, { auth: { flowType: 'pkce', detectSessionInUrl: true } });
    const { data } = await this.db.auth.getSession();
    this.session = data.session;
    this.db.auth.onAuthStateChange((_event, session) => {
      const changed = (session?.user.id ?? null) !== (this.session?.user.id ?? null);
      this.session = session;
      if (changed) void this.afterSignIn();
    });
    this.wireForms();
    await this.load();
    if (this.session && sessionStorage.getItem(INTENT_KEY) === this.intentKey()) {
      sessionStorage.removeItem(INTENT_KEY);
      void this.book();
    }
  }

  // --- Loading and showing the night ------------------------------------

  private async load(): Promise<void> {
    const { data, error } = await this.db!.rpc('session_booking_night_summary', {
      p_session_id: this.sessionId,
      p_occurrence_date: this.date,
      p_invite_code: this.invite,
    });
    this.el('loading').hidden = true;
    if (error || !data) {
      return this.fail("We couldn't find this night. The link may be out of date.");
    }
    this.night = data as Night;
    this.render();
  }

  private render(): void {
    const n = this.night!;
    this.el('club').textContent = n.club_name ?? '';
    this.el('title').textContent = n.title || 'Club night';
    this.el('when').textContent = this.whenText(n);
    this.el('where').textContent = [n.venue?.name, n.venue?.address].filter(Boolean).join(', ');
    this.el('night').hidden = false;
    this.el('price').textContent = this.priceText(n);
    this.el('places').textContent = this.placesText(n);
    this.el('pay-ways').textContent = this.payWaysText(n);
    this.renderSignedIn();
    this.renderNotes(n);
    this.renderMine(n);
    this.renderBookButton(n);
    this.el('cancel-rule').textContent = n.cancel_cutoff_hours > 0
      ? `You can cancel up to ${n.cancel_cutoff_hours} hours before.`
      : 'You can cancel up to the start.';
  }

  private whenText(n: Night): string {
    const day = new Date(this.date + 'T12:00:00Z').toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
    });
    if (!n.starts_at) return day;
    const start = new Date(n.starts_at).toLocaleTimeString('en-GB', {
      hour: '2-digit', minute: '2-digit', timeZone: n.timezone || 'Europe/London',
    });
    const end = (n.end_time || '').slice(0, 5);
    return `${day}, ${start}${end ? ' to ' + end : ''}`;
  }

  private priceText(n: Night): string {
    const me = n.me;
    if (me?.booking && me.booking.status !== 'cancelled') return money(me.booking.amount, n.currency);
    if (me?.member_status === 'member') return `${money(n.member_price, n.currency)} for members`;
    if (n.member_price !== n.visitor_price) {
      return `${money(n.visitor_price, n.currency)} (members ${money(n.member_price, n.currency)})`;
    }
    return money(n.visitor_price, n.currency);
  }

  private placesText(n: Night): string {
    if (n.capacity == null) return `${n.booked_count} booked`;
    const left = Math.max(0, n.capacity - n.booked_count);
    if (left > 0) return `${left} of ${n.capacity} left`;
    return n.waiting_count > 0 ? `Full, ${n.waiting_count} waiting` : 'Full';
  }

  private payWaysText(n: Night): string {
    if (n.visitor_price <= 0 && n.member_price <= 0) return '';
    const ways = [
      n.pay_on_night ? 'on the night' : null,
      n.pay_by_bank ? 'by bank transfer' : null,
      n.pay_link_url ? 'by the club\'s payment link' : null,
    ].filter(Boolean);
    return ways.length ? 'Pay ' + ways.join(', ').replace(/, ([^,]*)$/, ' or $1') + '.' : '';
  }

  private renderNotes(n: Night): void {
    const notes: string[] = [];
    const me = n.me;
    const now = Date.now();
    if (!n.runs_on_date) notes.push("The session doesn't run on this date.");
    else if (n.night_cancelled) {
      notes.push('This night is cancelled' + (n.cancelled_reason ? ': ' + esc(n.cancelled_reason) : '') + '.');
    } else if (!n.enabled) notes.push("This session isn't taking bookings.");
    else if (n.starts_at && Date.parse(n.starts_at) <= now) notes.push('This night has already started.');
    else if (n.opens_at && Date.parse(n.opens_at) > now) {
      notes.push(`Bookings open on ${new Date(n.opens_at).toLocaleString('en-GB', {
        weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
      })}.`);
    }
    if (me && !this.hasLiveBooking()) notes.push(...this.memberNotes(n, me));
    const box = this.el('notes');
    box.innerHTML = notes.map((t) => `<div class="notice notice-warn">${t}</div>`).join('');
    box.querySelector<HTMLButtonElement>('#resume')?.addEventListener('click', () => void this.resume());
  }

  /** Paused, pending, last visitor night, over the limit. HTML, escaped. */
  private memberNotes(n: Night, me: Me): string[] {
    const join = n.club_id ? ` <a href="${this.appLink('club', n.club_id, 'book-join')}">Join the club in the app</a>.` : '';
    if (me.member_status === 'paused') {
      const until = me.paused_until ? ' until ' + longDate(me.paused_until) : '';
      return n.paused_can_book_as_visitor
        ? [`Your membership is paused${until}, so you book as a visitor and pay the visitor price.`]
        : [`Your membership is paused${until}. <button id="resume" class="btn btn-secondary" type="button">Resume now</button>`];
    }
    if (me.member_status === 'pending') {
      return ['Your membership is waiting for the club to confirm it. You book as a visitor until then.'];
    }
    if (me.member_status === 'member' || n.visitor_night_limit == null || me.visitor_nights_used == null) return [];
    const next = me.visitor_nights_used + 1;
    const limit = n.visitor_night_limit;
    if (next === limit) return ['This is your last visitor night. Join the club to keep playing.' + join];
    if (next > limit && n.visitor_limit_blocks) {
      return [`You've used your ${limit} visitor nights. Join the club to keep playing.` + join];
    }
    if (next > limit) return [`You've had the club's ${limit} visitor nights. The host will see this booking is over the limit.` + join];
    return [];
  }

  private renderMine(n: Night): void {
    const b = n.me?.booking;
    const live = this.hasLiveBooking();
    this.el('mine').hidden = !live;
    if (!live || !b) return;
    const status = this.el('status');
    status.classList.toggle('waiting', b.status === 'waiting');
    status.innerHTML = b.status === 'booked'
      ? `You're booked.<small>${b.is_member ? 'Member price.' : visitorLine(b.visitor_night_number, n.visitor_night_limit)}</small>`
      : `You're on the waiting list${b.waiting_position ? `, number ${b.waiting_position}` : ''}.<small>If a place comes up you're booked straight away. Get the app to hear when.</small>`;
    this.renderPay(n, b);
    const lateWarn = n.cancel_by && Date.now() > Date.parse(n.cancel_by);
    const cancel = this.el('cancel') as HTMLButtonElement;
    cancel.hidden = false;
    cancel.textContent = b.status === 'waiting' ? 'Leave the waiting list' : 'Cancel my place';
    cancel.dataset.late = lateWarn && b.status === 'booked' ? '1' : '';
  }

  private renderPay(n: Night, b: NonNullable<Me['booking']>): void {
    const owes = b.status === 'booked' && b.amount > 0 && b.payment_status === 'unpaid';
    const pay = this.el('pay');
    const paid = this.el('paid') as HTMLButtonElement;
    pay.hidden = true;
    paid.hidden = true;
    this.el('paid-note').hidden = true;
    if (b.payment_status === 'paid_offline' || b.payment_status === 'paid_card') {
      pay.hidden = false;
      pay.innerHTML = '<p><strong>Paid.</strong> Thank you.</p>';
      return;
    }
    if (!owes) return;
    pay.hidden = false;
    pay.innerHTML = this.payHtml(n, b);
    if (b.player_says_paid_at) this.el('paid-note').hidden = false;
    else paid.hidden = !(n.pay_by_bank || n.pay_link_url);
  }

  private payHtml(n: Night, b: NonNullable<Me['booking']>): string {
    const parts = [`<p><strong>To pay: ${money(b.amount, b.currency)}</strong></p>`];
    if (n.pay_on_night) parts.push('<p>Pay at the hall on the night.</p>');
    const d = n.me?.payment_details;
    if (n.pay_by_bank && d?.bank_sort_code && d.bank_account_number) {
      const ref = d.reference_hint || this.defaultReference();
      parts.push(`<p>Or by bank transfer:</p><dl>
        ${d.bank_account_name ? `<dt>Name</dt><dd>${esc(d.bank_account_name)}</dd>` : ''}
        <dt>Sort code</dt><dd>${esc(d.bank_sort_code)}</dd>
        <dt>Account</dt><dd>${esc(d.bank_account_number)}</dd>
        <dt>Reference</dt><dd>${esc(ref)}</dd></dl>`);
    }
    if (n.pay_link_url) {
      parts.push(`<p><a class="btn" href="${esc(payLink(n.pay_link_url, b.amount, b.currency))}" target="_blank" rel="noopener">Pay ${money(b.amount, b.currency)} online</a></p>`);
    }
    if (n.payment_note) parts.push(`<p class="small">${esc(n.payment_note)}</p>`);
    return parts.join('');
  }

  private renderBookButton(n: Night): void {
    const btn = this.el('book-btn') as HTMLButtonElement;
    const now = Date.now();
    const open = n.enabled && n.runs_on_date && !n.night_cancelled
      && !(n.starts_at && Date.parse(n.starts_at) <= now)
      && !(n.opens_at && Date.parse(n.opens_at) > now);
    const me = n.me;
    const pausedBlock = me?.member_status === 'paused' && !n.paused_can_book_as_visitor;
    const limitBlock = me && me.member_status !== 'member' && n.visitor_limit_blocks
      && n.visitor_night_limit != null && me.visitor_nights_used != null
      && me.visitor_nights_used + 1 > n.visitor_night_limit;
    btn.hidden = !open || this.hasLiveBooking() || Boolean(pausedBlock) || Boolean(limitBlock);
    const full = n.capacity != null && n.booked_count >= n.capacity;
    btn.textContent = full ? 'Join the waiting list' : 'Book my place';
    this.el('cancel-rule').hidden = btn.hidden && !this.hasLiveBooking();
  }

  private renderSignedIn(): void {
    const user = this.session?.user;
    this.el('signed-in').hidden = !user;
    this.el('who').textContent = user?.email ?? 'your account';
  }

  private hasLiveBooking(): boolean {
    const s = this.night?.me?.booking?.status;
    return s === 'booked' || s === 'waiting';
  }

  // --- Actions ------------------------------------------------------------

  private async book(): Promise<void> {
    if (this.busy) return;
    if (!this.session) {
      sessionStorage.setItem(INTENT_KEY, this.intentKey());
      return this.showSignIn();
    }
    if (!(await this.profileReady())) return;
    await this.run(async () => {
      if (!(await this.joinIfInvited())) return;
      const { error } = await this.db!.rpc('book_session_night', {
        p_session_id: this.sessionId,
        p_occurrence_date: this.date,
      });
      if (error) throw error;
      window.nfCount?.('book-booked');
    });
  }

  /** A private session's link carries its invite code: join with it first. */
  private async joinIfInvited(): Promise<boolean> {
    const n = this.night!;
    if (!this.invite || n.me?.is_participant) return true;
    const { data, error } = await this.db!.rpc('redeem_session_invite', { p_code: this.invite });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.pending_approval) {
      this.flash('The host approves new players first. Once you\'re in, open this link again to book.');
      return false;
    }
    return true;
  }

  private async cancel(): Promise<void> {
    const b = this.night?.me?.booking;
    if (!b || this.busy) return;
    const late = (this.el('cancel') as HTMLButtonElement).dataset.late === '1';
    const ask = late
      ? "It's past the club's cut-off, so this place isn't refunded unless someone on the waiting list takes it. Cancel anyway?"
      : 'Cancel your place?';
    if (b.status === 'booked' && !confirm(ask)) return;
    await this.run(async () => {
      const { error } = await this.db!.rpc('cancel_session_booking', { p_booking_id: b.id });
      if (error) throw error;
    });
  }

  private async sayPaid(): Promise<void> {
    const b = this.night?.me?.booking;
    if (!b) return;
    await this.run(async () => {
      const { error } = await this.db!.rpc('say_session_booking_paid', { p_booking_id: b.id });
      if (error) throw error;
    });
  }

  private async resume(): Promise<void> {
    const clubId = this.night?.club_id;
    if (!clubId || !this.session) return;
    await this.run(async () => {
      const { data, error } = await this.db!
        .from('club_paid_memberships')
        .select('id')
        .eq('club_id', clubId)
        .eq('profile_id', this.session!.user.id)
        .eq('status', 'active')
        .maybeSingle();
      if (error) throw error;
      if (!data) return;
      const res = await this.db!.rpc('resume_club_membership', { p_membership_id: data.id });
      if (res.error) throw res.error;
    });
  }

  /** Runs an action, then reloads the night: the server decides the outcome. */
  private async run(action: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.setButtonsDisabled(true);
    this.el('problem').hidden = true;
    try {
      await action();
    } catch (e) {
      this.flash(refusal(e));
    } finally {
      this.busy = false;
      this.setButtonsDisabled(false);
      await this.load();
    }
  }

  // --- Signing in ---------------------------------------------------------

  private showSignIn(): void {
    this.el('signin').hidden = false;
    this.el('signin').scrollIntoView({ behavior: 'smooth' });
  }

  private async afterSignIn(): Promise<void> {
    this.el('signin').hidden = true;
    await this.load();
    if (this.session && sessionStorage.getItem(INTENT_KEY) === this.intentKey()) {
      sessionStorage.removeItem(INTENT_KEY);
      await this.book();
    }
  }

  private async oauth(provider: 'google' | 'apple'): Promise<void> {
    sessionStorage.setItem(INTENT_KEY, this.intentKey());
    const { error } = await this.db!.auth.signInWithOAuth({
      provider,
      options: { redirectTo: location.href },
    });
    if (error) this.flash(refusal(error));
  }

  private async sendCode(email: string): Promise<void> {
    const { error } = await this.db!.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true, emailRedirectTo: location.href },
    });
    if (error) return this.flash("We couldn't send the code. Check the address and try again.");
    this.el('sent-to').textContent = email;
    this.el('email-form').hidden = true;
    this.el('code-form').hidden = false;
  }

  private async verifyCode(email: string, token: string): Promise<void> {
    const { error } = await this.db!.auth.verifyOtp({ email, token, type: 'email' });
    if (error) this.flash("That code didn't work. Check it, or ask for a new one.");
  }

  /**
   * A new account agrees to the terms (13 or over) and gives a name before
   * booking, as the app's profile completion asks. The rest of completion
   * (what they came for, their sports) waits for the app.
   */
  private async profileReady(): Promise<boolean> {
    const { data } = await this.db!
      .from('profiles')
      .select('firstname, surname, terms_accepted_at')
      .eq('id', this.session!.user.id)
      .maybeSingle();
    if (data?.terms_accepted_at) return true;
    const first = (data?.firstname && data.firstname !== 'User') ? data.firstname : '';
    (this.el('firstname') as HTMLInputElement).value = first;
    (this.el('surname') as HTMLInputElement).value = data?.surname ?? '';
    this.el('about-you').hidden = false;
    this.el('about-you').scrollIntoView({ behavior: 'smooth' });
    return false;
  }

  private async saveAboutYou(): Promise<void> {
    const first = (this.el('firstname') as HTMLInputElement).value.trim();
    const surname = (this.el('surname') as HTMLInputElement).value.trim();
    const agreed = (this.el('terms') as HTMLInputElement).checked;
    if (!first) return this.flash('Add your first name so the host knows who you are.');
    if (!agreed) return this.flash('Tick the box to agree to the terms.');
    const { error } = await this.db!.from('profiles').update({
      firstname: first,
      surname: surname || null,
      terms_accepted_at: new Date().toISOString(),
    }).eq('id', this.session!.user.id);
    if (error) return this.flash("We couldn't save that. Try again.");
    this.el('about-you').hidden = true;
    await this.book();
  }

  // --- Wiring ---------------------------------------------------------------

  private wireForms(): void {
    this.el('book-btn').addEventListener('click', () => void this.book());
    this.el('cancel').addEventListener('click', () => void this.cancel());
    this.el('paid').addEventListener('click', () => void this.sayPaid());
    this.root.querySelectorAll<HTMLButtonElement>('[data-provider]').forEach((b) =>
      b.addEventListener('click', () => void this.oauth(b.dataset.provider as 'google' | 'apple')));
    const email = this.el('email') as HTMLInputElement;
    this.el('email-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (email.value.includes('@')) void this.sendCode(email.value.trim());
    });
    this.el('code-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = (this.el('code') as HTMLInputElement).value.trim();
      if (code) void this.verifyCode(email.value.trim(), code);
    });
    this.el('about-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.saveAboutYou();
    });
    this.el('signout').addEventListener('click', (e) => {
      e.preventDefault();
      void this.db!.auth.signOut().then(() => this.load());
    });
  }

  /** Store buttons carry the session through install; "I already have the app" opens it. */
  private wireAppLinks(): void {
    const id = UUID.test(this.sessionId) ? this.sessionId : null;
    const play = this.root.querySelector<HTMLAnchorElement>('#play');
    if (play) {
      play.href += '&referrer=' + encodeURIComponent((id ? 'session=' + id + '&' : '') + 'utm_source=nextfour_web&utm_campaign=book');
    }
    const openApp = this.root.querySelector<HTMLAnchorElement>('#open-app');
    if (openApp && id) {
      openApp.href = 'app.nextfour.mobile://app/sessions/' + id;
      openApp.hidden = false;
    }
  }

  private appLink(kind: 'club' | 'session', id: string, src: string): string {
    return `/open?${new URLSearchParams({ [kind]: id, src })}`;
  }

  private setButtonsDisabled(disabled: boolean): void {
    this.root.querySelectorAll<HTMLButtonElement>('button').forEach((b) => { b.disabled = disabled; });
  }

  private flash(message: string): void {
    const box = this.el('problem');
    box.textContent = message;
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  private fail(message: string): void {
    this.el('loading').hidden = true;
    this.flash(message);
  }

  private intentKey(): string {
    return `${this.sessionId}|${this.date}`;
  }

  private defaultReference(): string {
    const name = this.session?.user.user_metadata?.full_name || this.session?.user.email?.split('@')[0] || 'Name';
    return `${String(name).slice(0, 12)} ${this.date.slice(5)}`;
  }
}

// --- Helpers ----------------------------------------------------------------

function money(amount: number, currency: string): string {
  if (!amount || amount <= 0) return 'Free';
  const symbol = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : currency === 'USD' ? '$' : currency + ' ';
  return symbol + (Number.isInteger(amount) ? String(amount) : amount.toFixed(2));
}

function longDate(iso: string): string {
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

function visitorLine(number: number | null, limit: number | null): string {
  if (number == null) return '';
  return limit != null ? `Visitor night ${number} of ${limit}.` : `Visitor night ${number}.`;
}

/**
 * The amount filled in where the link allows it: monzo.me/<name>/<amount>
 * and paypal.me/<name>/<amount><currency>. Any other link is left alone.
 */
function payLink(url: string, amount: number, currency: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length !== 1) return url;
    const value = amount.toFixed(2);
    if (/(^|\.)monzo\.me$/i.test(u.hostname)) u.pathname = `/${parts[0]}/${value}`;
    else if (/(^|\.)paypal\.me$/i.test(u.hostname)) u.pathname = `/${parts[0]}/${value}${currency}`;
    return u.toString();
  } catch {
    return url;
  }
}

/** The sentence of a "CODE: Sentence" refusal, or a plain fallback. */
function refusal(e: unknown): string {
  const raw = (e as { message?: string })?.message ?? '';
  const coded = /^([A-Z][A-Z_]+): (.+)$/s.exec(raw.trim());
  if (coded) {
    const text = coded[2].trim().replace(/\.?$/, '.');
    return coded[1] === 'NOT_IN_SESSION'
      ? text + ' Open the session in the NextFour app and join it, then come back to this link.'
      : text;
  }
  if (/^(Only|Not|Session|Booking|This|There|You|Choose)\b/.test(raw)) return raw;
  return 'Something went wrong. Try again in a moment.';
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

'use strict';
// What the agent can do: read the player's builds, measure items in PoB2 and look prices up. Nothing here touches the game,
// writes a file or buys anything, and the arguments never reach a path or a command.
const MAX_ITEM_TEXT = 6000;
const MAX_RESULTS = 8;
const MAX_NOTES = 1500;

const PRICE_TYPES = ['Currency', 'Fragments', 'Runes', 'SoulCores', 'Essences', 'Idols', 'UncutGems', 'LineageSupportGems', 'Abyss', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium'];
const UNIQUE_TYPES = ['UniqueWeapons', 'UniqueArmours', 'UniqueAccessories', 'UniqueFlasks', 'UniqueCharms', 'UniqueJewels'];

const TOOL_NAMES = ['get_character', 'get_stats', 'test_item', 'list_upgrade_slots', 'find_upgrades', 'get_price', 'list_builds', 'get_build', 'choose_character'];

class ToolError extends Error {}

const PICKER_OPEN =
  'The app is now showing the player, right here in the chat, a card to pick the character and sync it. Stop: call no other tool and do not send them to another screen. Answer with one short sentence asking them to pick it in the card. When they do, a message arrives and you go on with what they asked.';
const NO_CHARACTER = 'There is no character yet. Ask the player to open Meu personagem and sync it with poe.ninja or paste a Path of Building code.';

// The poe.ninja address is the only place that keeps the character's name.
function nameOf(character) {
  const m = /^https:\/\/poe\.ninja\/poe2\/profile\/.*\/character\/([^/]+)$/.exec(character?.sourceUrl ?? '');
  try {
    return m ? decodeURIComponent(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const round = (n, digits = 0) => (typeof n === 'number' && Number.isFinite(n) ? Number(n.toFixed(digits)) : null);
const fold = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const itemLine = (i) => ({ slot: i.slot, name: i.name, base: i.base, rarity: i.rarity, mods: i.mods });
const gemLine = (g) => ({ name: g.name, level: g.level, support: g.support || undefined });

function stageView(stage) {
  return {
    title: stage.title || undefined,
    level: stage.userLevel ?? stage.level ?? undefined,
    items: stage.items.map(itemLine),
    skills: stage.groups.filter((g) => g.enabled !== false && g.gems.length).map((g) => g.gems.map(gemLine)),
    passive_points: stage.tree?.nodes.length ?? 0,
    notes: stage.notes ? stage.notes.slice(0, MAX_NOTES) : undefined,
  };
}

function statsView(data) {
  const n = data.build?.normalized;
  if (!n) throw new ToolError('Path of Building returned no numbers for this build.');
  const d = n.defense;
  return {
    main_skill: data.build.build?.main_skill_identity?.skill_name || undefined,
    context: data.context,
    dps: round(n.offense.primary_dps),
    full_dps: round(n.offense.full_dps),
    crit_chance: round(n.offense.crit_chance, 1),
    effective_hp: round(d.ehp),
    life: round(d.life),
    energy_shield: round(d.energy_shield),
    armour: round(d.armour),
    evasion: round(d.evasion),
    resistances: d.resists,
    resistance_caps: d.resist_cap,
    max_hit_taken: { physical: round(d.physical_max_hit), fire: round(d.fire_max_hit), cold: round(d.cold_max_hit), lightning: round(d.lightning_max_hit), chaos: round(d.chaos_max_hit) },
    mana: round(n.resources.mana),
    spirit_unreserved: round(n.resources.spirit_unreserved),
  };
}

function evaluationView(data) {
  return {
    recommended_slot: data.recommended_slot || undefined,
    slots: (data.slots || []).map((s) => ({
      slot: s.pob_slot,
      replaces: s.presentation?.baseline_line || 'empty slot',
      verdict: s.presentation?.verdict_label || s.presentation?.verdict,
      changes: (s.presentation?.rows ?? []).map((r) => ({ stat: r.label, now: round(r.cur, 1), with_item: round(r.cand, 1), percent: round(r.percent_delta, 1) ?? undefined })),
      warnings: s.presentation?.warnings,
    })),
  };
}

const listingView = (i) => ({
  name: i.name,
  base: i.base_name,
  price: i.price_label,
  price_in_divine: round(i.price_div, 3),
  dps_change: round(i.dps_delta),
  effective_hp_change: round(i.ehp_delta),
  dps_now: round(i.base_dps),
  effective_hp_now: round(i.base_ehp),
  spirit_missing: i.spirit_short?.missing || undefined,
  cannot_wear_yet: i.wear_warnings?.length ? i.wear_warnings : undefined,
  mods: ['enchant_mods', 'rune_mods', 'implicit_mods', 'explicit_mods'].flatMap((k) => (i.card?.[k] ?? []).map((m) => m.text)),
});

/**
 * deps: config(), log() → { character, level }, characterStage(), upgraderProfile(config), loadBuilds(), appBuilds(),
 * pob (PobWorker), searchUpgrades(opts), trade (TradeClient), pickCharacter(name) → true when the chat shows the picker.
 */
function createTools(deps) {
  // No character: the player picks it in the chat; without a chat (Claude's own window) they are told where to go.
  const noCharacter = (name = '') => new ToolError(deps.pickCharacter?.(name) ? PICKER_OPEN : NO_CHARACTER);

  function buildOpts() {
    const config = deps.config();
    const p = deps.upgraderProfile(config);
    if (!p) throw noCharacter();
    return {
      buildPath: p.xmlPath,
      pobPath: config.pob?.pobPath || '',
      context: p.context || 'MAP',
      itemSet: p.itemSetId || '',
      treeSet: p.treeSetId || '',
      loadout: p.loadoutId || '',
      skill: p.skillId || '',
    };
  }

  async function league(wanted) {
    const typed = str(wanted, 80);
    const saved = deps.config().price?.league;
    if (!typed && saved) return saved;
    const { list, suggested } = await deps.trade.leagues();
    if (!typed) return suggested;
    const hit = list.find((l) => fold(l.id) === fold(typed));
    if (!hit) throw new ToolError(`Unknown league. Known: ${list.map((l) => l.id).join(', ')}`);
    return hit.id;
  }

  const engine = (res) => {
    if (res?.ok) return res.data;
    throw new ToolError(`Path of Building: ${res?.error || 'failed'}`);
  };

  const tools = [
    {
      name: 'get_character',
      description: "The player's own character as last read by the app: name (when known), class, level, equipped items with their mods, skills with supports, and how old the data is. playing_now is the character in the game, which may be another one. Call this first in any question about the player's gear or build.",
      schema: { name: { type: 'string', description: 'Only when the player mentioned a character by name: that name.' } },
      async run({ name }) {
        const wanted = str(name, 60);
        const config = deps.config();
        const stage = await deps.characterStage();
        if (!stage) throw noCharacter(wanted);
        // Another character than the one asked for: never answered with the wrong gear.
        const known = nameOf(config.character);
        if (wanted && known && wanted.toLowerCase() !== known.toLowerCase() && deps.pickCharacter?.(wanted)) return { loaded_character: known, picker: PICKER_OPEN };
        const c = config.character ?? {};
        const live = deps.log();
        return {
          name: nameOf(c),
          class: c.ascendancy || c.className,
          level_in_data: c.level,
          data_updated_at: new Date(c.ninjaUpdated || c.pastedAt || 0).toISOString(),
          playing_now: live.character ? { character: live.character, level: live.level } : undefined,
          league: await league('').catch(() => undefined),
          ...stageView(stage),
        };
      },
    },
    {
      name: 'get_stats',
      description: "Damage, effective HP, resistances and other totals of the player's character, calculated by Path of Building 2. Use these numbers; never estimate them.",
      schema: { context: { type: 'string', enum: ['MAP', 'BOSS'], description: 'Against map monsters or bosses. Default: what the player uses in the Upgrader.' } },
      async run({ context }) {
        const opts = buildOpts();
        if (context === 'MAP' || context === 'BOSS') opts.context = context;
        return statsView(engine(await deps.pob.loadBuild(opts)));
      },
    },
    {
      name: 'test_item',
      description: "Puts an item on the player's character in Path of Building 2 and returns what changes in damage and defence in each slot it fits. Use it for drops: item_text is the text the game copies with Ctrl+C (or Ctrl+Alt+C) on the item.",
      schema: { item_text: { type: 'string', description: 'Full item text as copied from the game, or in Path of Building format.' } },
      required: ['item_text'],
      async run({ item_text }) {
        const text = str(item_text, MAX_ITEM_TEXT);
        if (text.split('\n').length < 2) throw new ToolError('This is not a full item text. Ask the player to copy the item in the game with Ctrl+C and paste it here.');
        return evaluationView(engine(await deps.pob.evaluateItem({ ...buildOpts(), itemRaw: text })));
      },
    },
    {
      name: 'list_upgrade_slots',
      description: 'Slots of the character that find_upgrades can search, with the item worn in each one.',
      schema: {},
      async run() {
        const meta = engine(await deps.pob.traderGetMeta(buildOpts()));
        return meta.slots.filter((s) => s.supported).map((s) => ({ slot: s.slot_name, wearing: s.equipped?.title || s.equipped?.name || 'empty' }));
      },
    },
    {
      name: 'find_upgrades',
      description: "Searches the official trade site for items better than the one worn in a slot, and measures each one in Path of Building 2. Slow (up to a minute or more) and the site limits searches: call it for one slot at a time and only when the player wants to buy. The player buys by hand; you cannot.",
      schema: {
        slot: { type: 'string', description: 'Slot name exactly as list_upgrade_slots returns it.' },
        max_price: { type: 'number', description: 'Highest price, in max_price_currency.' },
        max_price_currency: { type: 'string', enum: ['divine', 'exalted', 'chaos'] },
        league: { type: 'string', description: 'Default: the league picked in the app.' },
      },
      required: ['slot'],
      async run({ slot, max_price, max_price_currency, league: wanted }) {
        const opts = buildOpts();
        const meta = engine(await deps.pob.traderGetMeta(opts));
        const info = meta.slots.find((s) => s.supported && fold(s.slot_name) === fold(slot));
        if (!info) throw new ToolError('Unknown slot. Call list_upgrade_slots.');
        const price = typeof max_price === 'number' && max_price > 0 ? max_price : null;
        const data = engine(
          await deps.searchUpgrades({
            ...opts,
            slotName: info.slot_name,
            nodeId: info.node_id ?? undefined,
            league: await league(wanted),
            fetchPages: 3,
            statWeights: meta.default_weights,
            maxPrice: price,
            maxPriceType: price ? (['divine', 'exalted', 'chaos'].includes(max_price_currency) ? max_price_currency : 'divine') : null,
          }),
        );
        return { league: data.league, slot: info.slot_name, wearing: data.equippedLabel, found: data.total, search_link: data.fullTradeUrl || undefined, best: data.items.slice(0, MAX_RESULTS).map(listingView) };
      },
    },
    {
      name: 'get_price',
      description: 'Price today on poe.ninja of a currency, rune, essence, gem or unique item, by its English name. Rare items have no price here: use find_upgrades.',
      schema: { name: { type: 'string', description: 'English name or part of it.' }, league: { type: 'string' } },
      required: ['name'],
      async run({ name, league: wanted }) {
        const words = fold(str(name)).split(' ').filter(Boolean);
        if (!words.length) throw new ToolError('Which item?');
        const id = await league(wanted);
        const currency = await deps.trade.ninja(id, 'Currency', false, { watch: false });
        const rates = currency?.rates ?? {};
        const hits = [];
        let failed = 0;
        for (const type of [...PRICE_TYPES, ...UNIQUE_TYPES]) {
          const page = await deps.trade.ninja(id, type, false, { watch: false }).catch(() => (failed++, null));
          for (const line of Object.values(page?.lines ?? {})) {
            const text = fold(line.name);
            if (words.every((w) => text.includes(w))) hits.push({ name: line.name, base: line.base || undefined, category: type, divine: round(line.value, 4), exalted: rates.exalted ? round(line.value * rates.exalted, 1) : undefined, change_7_days_percent: round(line.change) ?? undefined, exact: text === words.join(' ') });
          }
          if (hits.some((h) => h.exact)) break;
        }
        if (!hits.length) throw new ToolError(failed ? 'poe.ninja did not answer now. Try again later.' : `Nothing called "${str(name)}" on poe.ninja in ${id}.`);
        hits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.divine - a.divine);
        return { league: id, prices: hits.slice(0, 12).map(({ exact, ...h }) => h) };
      },
    },
    {
      name: 'list_builds',
      description: "Builds the app knows: the player's own library (with the followed one marked) and the guides that come with the app. Use it to suggest a build; get_build opens the ones of the library.",
      schema: {},
      async run() {
        const active = deps.config().follow?.activeId || '';
        return {
          library: deps.loadBuilds().map((b) => ({ id: b.id, name: b.name, class: b.ascendancy || b.className, character: b.character || undefined, stages: b.stages.length, following: b.id === active || undefined })),
          guides: deps.appBuilds().map((b) => ({ name: b.name, class: b.ascendancy || b.class, skill: b.skill, summary: b.summaryEn || b.summary, league: b.league, links: (b.links ?? []).map((l) => l.url) })),
        };
      },
    },
    {
      name: 'get_build',
      description: "One build of the player's library: items, skills and points of a stage. Compare it with get_character to tell what is missing.",
      schema: { id: { type: 'string', description: 'id from list_builds.' }, stage: { type: 'integer', description: 'Stage number, from 1. Default: the last one.' } },
      required: ['id'],
      async run({ id, stage }) {
        const build = deps.loadBuilds().find((b) => b.id === str(id, 80));
        if (!build) throw new ToolError('No build with this id. Call list_builds.');
        const n = Number.isInteger(stage) && stage >= 1 && stage <= build.stages.length ? stage : build.stages.length;
        if (!n) throw new ToolError('This build has no stages.');
        return { name: build.name, class: build.ascendancy || build.className, stages: build.stages.map((s, i) => ({ number: i + 1, title: s.title, level: s.userLevel ?? s.level ?? undefined })), stage: n, ...stageView(build.stages[n - 1]) };
      },
    },
  ];

  tools.push({
    name: 'choose_character',
    description: "Shows the player a card in the chat to pick and sync another of their characters. Use it when they talk about a character that is not the one get_character returns, or when it is not clear which one they mean.",
    schema: { name: { type: 'string', description: 'Character the player mentioned, if any.' } },
    async run({ name }) {
      if (!deps.pickCharacter?.(str(name, 60))) throw new ToolError('The picker only opens in the chat of the app. Ask the player to sync the character in Meu personagem.');
      return { picker: PICKER_OPEN };
    },
  });

  const byName = new Map(tools.map((t) => [t.name, t]));
  return {
    list: () =>
      tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object', properties: t.schema, required: t.required ?? [], additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      })),
    names: () => [...byName.keys()],
    /** → { text, isError }: a failure is an answer the model can read, never an exception. */
    async call(name, args) {
      const tool = byName.get(name);
      if (!tool) return { text: `Unknown tool: ${name}`, isError: true };
      const given = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const missing = (tool.required ?? []).filter((k) => given[k] === undefined || given[k] === '');
      if (missing.length) return { text: `Missing: ${missing.join(', ')}`, isError: true };
      try {
        return { text: JSON.stringify(await tool.run(given)), isError: false };
      } catch (err) {
        deps.dlog?.('agente: ferramenta falhou', { nome: name, msg: String(err?.message || err).slice(0, 200) });
        return { text: String(err?.message || err), isError: true };
      }
    },
  };
}

Object.assign(exports, { createTools, TOOL_NAMES, PRICE_TYPES, UNIQUE_TYPES });

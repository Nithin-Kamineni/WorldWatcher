# WorldWatcher: how many clicks a DM needs, and how to cut them

**Counts first traced from the client code on 2026-09-25 (now the "Prev Now" column) and re-counted on 2026-11-28 after the click-reduction pass ("Now").** Each **step** is one click, one hotkey, one drag, or one typed entry (typing plus Enter counts as one step). A hotkey that opens a box and the entry typed into it are two steps. Each row starts from the page where the task normally happens.

**Headline:** across the 33 rows that had a count on 2026-09-25, the total was **148 steps**. It is now **58**, a 61% cut, against a target of **55**. Seven tasks that were impossible or missing now take 1–2 steps. Only four rows miss their target, each by one step (see section 7).

## 1. Combat (Map page)

| Task | Prev Now | Now | Target | How it got there |
|---|:-:|:-:|:-:|---|
| Start a prepared encounter (5 creatures) | **~12** | **2** | **2** | Tokens panel, then ▶ "Run on map" on the encounter row. It places every creature as a linked token on the free grid squares nearest the view centre, rolls initiative and starts turn 1, all as one undo step. It takes 1 step from Play or the Encounters page (`?runEncounter=<id>`) |
| Start combat with tokens already on the map | 3 (2 keys) | **1** | **1** | "Start Combat" (roll + start) is on the quick bar by default (Alt+R) |
| Enter the players' initiative rolls | 2 per PC | 1 per PC | 1 per PC | Tab or Enter jumps straight to the next d20 field and selects its value |
| Next turn / previous turn | 1 / key only | 1 / 1 | 1 / 1 | Previous-turn button beside Next, and on the quick bar |
| Add a condition to a token | 3–4 | **2** | **2** | Right-click the token for a condition chip row, then tick. The menu stays open for a second tick |
| Damage one token | 3 | **2** | **2** | Select the token, type `-7⏎` (`+5⏎` heals, `2d6+3⏎` rolls). It is 1 step when it is that token's turn and nothing is selected |
| Fireball on 4 goblins (2 save for half) | **~10** | **3** | **3** | Template hotkey + drag, "Apply to 4", then `8d6⏎`. Every creature rolls its own save from its stat block, and halving is automatic. Add 1 step the first time you set the DC; it is remembered after that |
| Place an AoE template | 3 (+2 colour) | **2** | **2** | C / V / Q / X per shape, then drag with a feet readout and grid snap (Alt for free). Colour is still the toolbar picker |
| Move or resize a placed AoE | impossible (erase and redraw, 3) | 1 | 1 | Drag the template's move handle or its resize/aim handle. Edits now save and sync |
| Add a creature mid-combat | 4 | **2** | **2** | Ctrl+K and `goblin⏎` on "Add Goblin to map", or Alt+Q Quick Add. It drops at the view centre and rolls initiative mid-combat |
| Change one combatant's initiative | 4 | 2 | 2 | Click the number on the row, type, ⏎ |
| Open a creature's stat block | 1 | 1 | 1 ✓ | Double-clicking a token |
| Roll 8d6 | **9** | **2** | **2** | D, then `8d6⏎` in the notation box (multi-term like `2d6+1d8+3` works) |
| Reveal a fog area | 4 | 2 | 2 | F (or the toolbar brush) arms the reveal brush, then drag. The brush stays armed after the popover closes |

```mermaid
flowchart LR
  subgraph PREV["Start an encounter, 2026-09-25: ~12 steps"]
    A[Ctrl+K and find the map] --> B[Tokens tab] --> C[Encounters tab] --> D[Lock] --> E[Drag token x5] --> F[Initiative rail] --> G[Roll] --> H[Start]
  end
  subgraph NOW["Now: 2 steps (1 from Play or Encounters)"]
    X["Tokens panel"] --> Y["▶ Run on map: tokens placed, initiative rolled, turn 1 active"]
  end
```

## 2. Random generators (Play > Items > Random Tables)

| Task | Prev Now | Now | Target | How it got there |
|---|:-:|:-:|:-:|---|
| Random NPC | **6** | **2** | **2** | Card dice opens one screen with every table already rolled, editable and re-rollable per field, then Save. The old wizard sits behind "Customise tables…" |
| Manual NPC | 5 | 3 | 2 | Ctrl+K, `new npc⏎` opens the dialog with Name focused, then name⏎ saves |
| Random place / settlement | 5 | **2** | **2** | The same one-screen preview: dice, then Create article |
| Random tavern | ~6 (manual) | **2** | **2** | The "Tavern" chip on the Place card, then Create |
| Random shop and inventory | **doesn't exist** | **2** | **2** | New Shop Builder: Roll, then Create shop. Stock is drawn from the item compendium by rarity and stored as FK references (`article_stock_items`) |
| Random encounter | 5 | **2** | **2** | Roll opens straight on the rolled preview, then Add |
| …and then run it | +~12 | **+1** | **1** | ▶ "Run on map" on the row, or "Save & run on map" in the preview |
| Random scenario / plot hook | 3, then retype into a quest (~8) | **2** | **2** | Plot Hook card: Roll (premise + twist + climax), then "Save as quest" |
| Roll any table | 1 | 1 | 1 ✓ | The row's dice icon |
| Pin a table | 2 | 1 | 1 | Pin icon on the browse row |

```mermaid
flowchart LR
  subgraph PREV["Random NPC, 2026-09-25: 6 clicks"]
    a[Build] --> b[Continue to rolls] --> c[Roll all] --> d[Review] --> e[Continue to NPC] --> f[Add NPC]
  end
  subgraph NOW["Now: 2 clicks"]
    x["🎲 on the NPC card (rolls every table)"] --> y["Save (edit inline if wanted)"]
  end
```

## 3. Running the session (Play page)

| Task | Prev Now | Now | Target | How it got there |
|---|:-:|:-:|:-:|---|
| Home to a running Play page | 3 (1 via Resume) | **1** | **1** | "Run" on every campaign card makes the campaign active and opens Play. The first time a campaign's session is started, Play's setup screen adds 2. On World Home the cards' section starts collapsed (2) |
| Look up a creature | 5 from default tabs | **2** | **2** | Ctrl+K, `goblin⏎` opens the stat block over Play. Spells, items and conditions open their own popups |
| Read a spell or item's full text | +1 and you leave Play (160-character preview) | 1 | 1 | Expanding the row shows the full text inline |
| Look up a condition (Prone, Grappled…) | **impossible** | 1 | 1 | `@Prone` in the mention picker; reading it later is a 0-click hover |
| Information popup on an @mention | click, 250 ms wait, takes over a pane | **0** | **0** | Hover card; a click pins it, with "Open in Items" / "Full view" |
| Get a chat pane in the default layout | 2–3 (switch + start thread) | **0** | **0** | A campaign with no saved layout starts with session, Items and chat panes, and the thread is picked or created automatically. Saved layouts are untouched |
| Send a chat message | 3 | 2 | 2 | Enter jumps to the composer, then type⏎. Focus also lands there after starting or switching a thread |
| Roll anything but a d20 | **impossible** | 1 | 1 | `/r 2d6+3 stealth⏎` throws the 3D dice and logs the result to the thread |
| Quick session note | 3 | 2 | **1** | `Ctrl+.` then text⏎ appends to the running session note |
| Open the map / an NPC from Play | 2 / 5 | 1 / 2 | 1 / 2 | New Map pane kind (map list + live player view; one click opens the map page). Ctrl+K, name⏎ opens the NPC in place |
| Advance time, weather, recap, timers | don't exist | 1 each | 1 each | Session bar: in-game clock (+10m / +1h / +8h, skip to dawn/dusk), d20 weather, a one-click timer, Recap of the last session note |

## 4. Prep

| Task | Prev Now | Now | Target | How it got there |
|---|:-:|:-:|:-:|---|
| New quest / faction | 5 | 3 | 2 | Ctrl+K, `new quest⏎`, name⏎ (Enter on Name now saves). `?new=1` already worked on Notes and World Manager; the missing pieces were palette Enter and Enter-to-save |
| New article | 4 | 3 | 3 | The last template is remembered: New article, name, Save. "Change type" returns to the picker |
| New note | 2 | 2 | 2 ✓ | Unchanged |

## 5. Bugs that added clicks

| Bug | Effect | Status |
|---|---|---|
| Clicking a campaign never makes it the active campaign | Play, the Run menu and the palette stay disabled until a campaign URL is visited | ✅ Fixed: the campaign route sets the active campaign before redirecting |
| The command palette has no arrow-key or Enter selection | Every palette use needs a mouse click | ✅ Fixed: ↑/↓ wrap, Enter, hover highlight, ARIA combobox |
| The palette labels Play as "Coming soon" | DMs don't find it | ✅ Fixed: removed from every working page; it stays on Atlas, Timeline and Tools, which really are placeholders |
| Alt+Shift+I during combat re-rolls everyone | The round and turn are lost, with no confirmation | ✅ Fixed: asks "Re-roll initiative mid-fight?" during combat |
| Reset layout / Clear window have no confirmation | Every pin is wiped | ✅ Fixed: both confirm |
| J/K steps through tokens in placement order, not initiative order | Keyboard targeting is useless | ✅ Fixed: turn order first, starting on whoever's turn it is |
| Move Up/Down, Quick Add, Player View are unwired | They are in the shortcut settings and on the toolbar defaults, but do nothing | ✅ Fixed: Move Up/Down and Quick Add work. Player View was already wired by 2026-11-28 |

## 6. The five changes that mattered most (all shipped)

```
 Steps saved per session (estimate, a typical 3-fight session)
 1 Run-on-map (one-click encounter start)   ████████████████████  ~30  ✅
 2 AoE "apply to tokens inside" + auto saves ███████████████       ~21  ✅
 3 Dice notation (panel + /r in chat)        ██████████            ~14  ✅
 4 Generators collapse to Roll -> Save       ████████              ~12  ✅
 5 Hover info cards + Ctrl+K entity search   ███████               ~10  ✅
```

1. **Run on map.** One button places the roster, rolls initiative and starts turn 1.
2. **AoE shapes are targeting tools.** "Apply to N" damages everything inside once, with per-creature saves and halving.
3. **Dice notation everywhere.** `8d6` in the dice panel (D) and `/r` in chat; typed damage accepts dice too.
4. **Two-click generators.** Roll → Save for NPC, place, tavern, encounter and the new shop builder; "Save as quest" for hooks.
5. **Zero-click information.** Hover cards on mentions and conditions, and a Ctrl+K search that covers the compendium.

## 7. Where Now is still above Target

| Task | Now | Target | Why |
|---|:-:|:-:|---|
| Manual NPC | 3 | 2 | Ctrl+K counts as its own step. 2 would need a dedicated "New NPC" hotkey |
| New quest / faction | 3 | 2 | Same as Manual NPC |
| Quick session note | 2 | 1 | The hotkey and the typed note are counted separately. That is the floor for any typed entry |
| Home to a running Play page | 1 (3 first time) | 1 | The first visit to a never-started session still shows Play's setup screen |

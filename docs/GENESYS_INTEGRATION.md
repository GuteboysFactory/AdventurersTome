# Genesys VTT and Tome integration v1

The bridge runs in a Foundry world whose system ID is `genesys-vtt`. Both products can run independently. The Relationships bridge reads the current viewer's data on demand and opens the corresponding card on the Genesys sheet.

## Genesys provides relationships

Export `game.genesysVTT.relationships` with these methods. A provider can expose `version: 1`. An explicit unknown version disables the bridge. The namespace casing is intentional. The existing dice interface remains at `game.genesysVtt.dice`.

| Member | v1 contract |
| --- | --- |
| `listRelationships(actorUuid)` | An array, or promise of an array, filtered for the authenticated viewer. Return an empty array if access is denied. |
| `openRelationship(actorUuid, relationshipId)` | Open the specified relation on the actor's Genesys sheet. Return `false` if missing or denied. Recheck permissions before opening. |

The source is a world Actor UUID. The pair `(actorUuid, id)` identifies a relation even when its target changes or has no Actor. Return string `id` and `name`. Optional fields are `portrait` (image path), `actorUuid` (target UUID), `type`, `subtype`, `attitude`, `trust` (number or label), `lifeStatus`, `lastKnownLocation`, `description`, `visibility`, `revision` (integer or opaque string), and `history` (ordered entries with `summary` and optional `date`). Text is rendered as plain text. Tome also omits a returned row tagged `visibility: "gm"` for non-GM viewers. Genesys must apply all visibility and field-level rules before returning data. A portrait path, target UUID, and history entry must be independently safe for that viewer.

Tome presents these data on demand in the source character's profile. An optional target link opens a readable world Actor's Tome profile. Tome does not index, export, store, or generate reverse links from these records. Opening a card rechecks the visible list. Genesys owns writes, revisions and history. The v1 bridge has no mutation endpoint.

When data changes outside the Actor document, Genesys may emit the local hook `genesysVttRelationshipsChanged` without payload after updating the current viewer's data. Tome refreshes the open profile.

## Tome provides presentation and tools

Locate the active module through `game.modules.get("adventurers-tome")?.api`. Subscribe to `adventurersTomeIntegrationReady` and check again when opening a tool. An unavailable API leaves Genesys's own tools in place. The active system can consume the bridge without registering as an external module.

| `api.genesys.hasCapability(name)` | Call |
| --- | --- |
| `relationships` | `api.genesys.listRelationships(actorUuid)` or `api.genesys.openRelationship(actorUuid, relationshipId)` |
| `tokenBuilder` | `api.tokenBuilder.open(actorUuid)` |
| `portrait` | `api.tokenBuilder.open(actorUuid, { portrait: true })` |
| `diceVisualization` | `api.diceTable.prepareChatStage(resolvedDice, { whisper, blind, sceneId })` |
| `profileNavigation` | `api.genesys.openProfile(actorUuid)` or `api.openRef(api.refForDocument(actor))` |

Capability discovery is local and is not authorization. Token Builder checks edit access on open. The dice capability reflects client preferences, synchronized reveal and competing visualizers. The existing parser already handles public native Genesys chat cards. A native card and an explicit stage must be posted as one roll, never as two messages. `prepareChatStage` accepts evaluated rolls or descriptors `{ kind, value, faces }`, returns timing or `null`, and does not roll dice. Whisper and blind rolls retain Foundry's native chat behavior. Profile navigation checks document access.

### Optional chat styling

For an explicit stage in a Genesys chat card, set these CSS custom properties on the element marked with `data-at-dice-stage` or on one of its ancestors. Defaults match Tome’s existing chat preview. Tome still supplies the die artwork, type colours, reveal order and map animation.

| Property | Applies to | Default |
| --- | --- | --- |
| `--at-dice-chat-size` | Fixed width and height of a chat die | `1.65rem` |
| `--at-dice-chat-gap` | Spacing between chat dice | `.35rem` |
| `--at-dice-chat-border` | Chat die border colour | `#a47f50` |
| `--at-dice-chat-symbol-size` | Size of a Genesys chat symbol | `1em` |

## Compatibility tests

Test on Foundry 13.351 and 14.371 with GM, Actor owner and unrelated player. Compare Tome on and off, missing provider, denied relations, two targets with the same name, an unlinked relation, relinking and revocation. Verify that only authorized clients receive row data, including portraits and history, and that native Genesys controls still work independently.

## GAP adventure import

In a Genesys VTT world, open **Tome → Import & Export → Import Adventure (GAP)** as GM. Choose a `.gap` or source `.zip`, then click **Preview Adventure**. The preview checks the adventure manifest, encounter references and checksums for the JSON and maps it reads. Choose **Import GM brief** on a reviewed encounter to create a private Journal Entry. Selecting the same encounter again opens the existing import result without overwriting the journal.

**Import Adventure** creates a GM-only library in **Tome → Campaign Tools → Adventures**. It shows the package order, planned chapters and imported encounter briefs. The GM can open any encounter directly or create a private side track in any chapter. Compatibility with earlier imports comes from reading the private Journal Entry and its existing Scene and Actor links. A subsequent whole-adventure import adds chapter metadata to existing briefs without replacing their content.
GAP import registers map records in **Campaign Tools → Adventures → Map Studio** and creates no world Scenes or map uploads. In Map Studio, choose and preview a map from a separately installed, active Foundry scene compendium. The selected map is imported as an inactive Scene with its native geometry. When replacing an existing tactical map, Tome archives the old Scene and uses the new one in the adventure. Select **Keep existing map as an overview** to retain a city map alongside the battle map. Review vision and access before activating any imported map.

**Import encounter and roll sheets** creates Genesys adversary sheets with weapons and document links on the private GM brief. The GM places tokens manually when a scene is ready. Optional participants are included only when selected. A named participant without a stat block stays listed in the brief, with an import warning.

Use **Goblin Raid – Initial Assault** as the joint integration fixture. It creates one Actor for the three-member Goblin Raider group. An imported weapon's numerical damage is used as its fixed value. The importer reuses Actors and journals by package identity on retry or reimport, preserving GM edits and existing Map Studio bindings.

## Adversary Forge

The active GM can open Adversary Library from **Campaign Tools → NPCs, Contacts & Items** or the Actors directory. In Genesys VTT worlds, Tome uses the system's v1 Forge service for templates and actor creation. Dropping a supported portrait on the active token layer opens the placement workflow at that point. Hold Shift to use the scene import workflow.

Check availability through the Genesys adapter's adversaryForge capability. The GenesysAdversaries API also exposes canOpen and openLibrary. Its handlesCanvasDrop getter tells the provider when Tome is handling canvas drops. With Tome unavailable, Genesys handles its own library and drops.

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
| `privateNpcV1` | `api.genesys.privateNpc.read(ref, section)` and `api.genesys.privateNpc.subscribe(onInvalidate)` |
| `privateCharacterProfileV2` | `api.genesys.privateNpc.read(ref, "characterProfile")` and the same invalidation subscription |
| `tokenBuilder` | `api.tokenBuilder.open(actorUuid)` |
| `portrait` | `api.tokenBuilder.open(actorUuid, { portrait: true })` |
| `diceVisualization` | `api.diceTable.prepareChatStage(resolvedDice, { whisper, blind, sceneId })` |
| `profileNavigation` | `api.genesys.openProfile(actorUuid)` or `api.openRef(api.refForDocument(actor))` |

Token Builder accepts a dropped browser file via `await api.tokenBuilder.open(actorUuid, { portrait: true, file })`. Pass the `File` from `event.dataTransfer.files` directly. The Actor object used by Character Creator also works in place of its UUID. Supported formats are PNG, JPEG, WebP, GIF and AVIF up to 25 MB. Tome previews the file locally, keeps it available when switching between Portrait and Token, and uploads when the user saves. The returned dialog follows the same close and mode-switch behavior as an editor opened without a file.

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

Campaign Info is opt-in during GAP import. Tome uses the package title and previews any public welcome copy before applying it. GAP can supply an optional `adventure.campaignPresentation` object with `visibility: "player-public"`, `defaultVisible: true`, and the optional plain-text `campaignSubtitle`, `welcomeTitle` and `welcomeText` fields. GM-only adventure text never supplies that welcome copy.

GAP talent assignments resolve by stable source ID against the package's definitions and the Genesys talent library. Explicitly public mechanical talents can be embedded on NPC Actors. Reimport adds missing talents and preserves existing items, ranks and play state. Private assignments, narrative guidance and proposed custom rules are saved to the importing GM's Private Vault. Missing definitions and a locked Vault are reported.

### Private NPC API v1

The bridge is available in Genesys worlds. Use `read({actorUuid}, section)` for a world NPC, or `read({packId, sourceId}, section)` for its canonical imported Actor. Read `talents`, `abilities` and `gmInstructions` separately. A successful response contains `{status: "ok", actorUuid, entries}`. Entries contain plain-text `title` and `text`, `assignmentId`, `definitionId`, optional `rank` and `enabled`, and `use` set to `manual-review` or `gm-reference`. Render the strings as text. The bridge provides no executable rules.

Tome checks the active GM's own Vault before looking up an Actor. A denied or locked request returns `{status: "unavailable"}`. An authorized lookup with no matching Actor returns `{status: "not-found"}`. An authorized Actor with no entries for a section returns an empty list. Reimport an older GAP to populate the section and assignment metadata on existing Vault entries.

`subscribe(onInvalidate)` returns a function that removes the local subscription. On invalidation, clear the private sections immediately and discard pending results before starting new reads. Verify the response Actor UUID before rendering. Unsubscribe when the sheet closes. Treat a missing Tome API or an unavailable response as an empty private section and keep the normal Genesys sheet usable.

### RC10 Character Profiles

Use `hasCapability("privateCharacterProfileV2")` for the GM-only Biography and Creature Lore section. Pass the canonical GAP Actor UUID, or the package ID plus stable Actor source ID. A successful response includes the Actor UUID and plain-text entries shaped as `{fieldKey, title, text}`. Use `fieldKey === "biography"` to identify the Biography or Creature Lore heading. Apply the same invalidation, UUID and session checks as the other private NPC sections. This section does not carry introduction candidates, references to unpublished sources, or mechanics.

Tome imports the profile and introduction candidates into the importing GM's Private Vault. It exposes the private profile under Biography & Lore on the Actor and linked World views. Reimport refreshes source text while preserving GM corrections and the Actor's state. Recipient-specific Reveal remains unavailable for GAP profiles. The import receipt reports PARTIAL when it has stored candidates for future review.

The RC7 Aldern Foxglove case expects two abilities and two GM instructions. Verify the authorized GM view, lock and role changes, session changes, and recipient-specific Reveals with two player clients on Foundry 13.351 and 14.371. Reveal does not grant access to this API.

### Protected GAP attacks

The GAP loader uses the stable attack ID and the qualities and ranks in the structured attack record. Unclassified or private profiles are saved as manual GM references and are excluded from embedded and world Items and adventure reference Journals. Explicitly public attacks require an explicitly public Actor and attack. Tome keeps damage fixed and does not add a characteristic modifier.

Private attacks appear as `gm-reference` entries in `privateNpcV1.read(ref, "gmInstructions")`. The two identifier fields contain the stable attack ID. The API sends the GM's plain-text reference without returning the structured profile, the legacy archive or an executable action. Genesys must obtain a separately authorized execution path before offering these attacks in combat. Public combat outcomes must follow the selected roll mode and must omit private attack data.

On a world copy, select **Repair legacy private attacks in this world copy** before reimporting. Tome saves identifiable older attack Items and source Journals to that GM's Private Vault before removing the replicated copies. The repair preserves Actors and their game state. Ambiguous weapons, concurrent edits and unlinked token copies are reported for GM review. Keep player access to the world restricted until the repair and a client review are complete.

A gear-reference information notice does not change `PASS`. The receipt stays `PARTIAL` if required mechanics are unavailable, if records fail or if private attacks cannot be offered through a secure execution path.

### Private Attack API v1 for joint QA

On a test world copy using a Tome QA package, enable **Test private Genesys attacks** in Configure Settings. The capability is off by default. Reimport to identify structured Vault profiles from a GAP archive. QA.18 notes and unclassified legacy profiles remain manual references until a structured, explicitly private definition is imported.

The active GM can discover `api.genesys.hasCapability("privateAttackV1")` and call `api.genesys.privateAttack.authorize({actorUuid, attackId, targetUuid, sceneId, encounter, turn, range, mode, commandId})`. Capability discovery requires an unlocked Vault. The result is `{status:"unavailable"}` or `{status:"ok", actorUuid, attackId, mode, commandId, profile:{name, visibility:"gm-private", damageMode:"fixed", damage, critical, skillId, range, qualities:[{id,rank}]}}`. The caller's turn value is opaque to Tome. `actorUuid` identifies the Vault's source World Actor. For an unlinked token, Tome independently resolves the active synthetic Actor through Genesys initiative and checks that its base Actor matches the request. The full request is tied to the observed scene, encounter, actual attacker, target and active turn. The profile exists only in the authorized local GM path.

`valid(commandId)` rechecks the grant synchronously. Vault changes, session changes, scene departure and invalid encounters revoke the grant. Tome refuses a repeated authorization ID during the same page session. Genesys must revalidate immediately before execution and own durable, idempotent application and recovery across reloads or disconnects. The QA toggle does not constitute production approval.

## Adversary Forge

The active GM can open Adversary Library from **Campaign Tools → NPCs, Contacts & Items** or the Actors directory. In Genesys VTT worlds, Tome uses the system's v1 Forge service for templates and actor creation. Dropping a supported portrait on the active token layer opens the placement workflow at that point. Hold Shift to use the scene import workflow.

Check availability through the Genesys adapter's adversaryForge capability. The GenesysAdversaries API also exposes canOpen and openLibrary. Its handlesCanvasDrop getter tells the provider when Tome is handling canvas drops. With Tome unavailable, Genesys handles its own library and drops.

### RC11 Trueblood references

Tome imports the protected Trueblood extension into the importing GM's Private Vault. Adventures shows story beats under their source chapter and links existing encounters by stable ID. Approved release of artwork uses the existing encrypted whisper to explicit recipients. The artwork is held in the user's Vault, with no Actor image URL or ordinary FilePicker upload for that artwork.

The RC11 NPC stat drafts remain in Private Vault and the Foundry Actors are neutral placeholders with stable UUIDs and opaque correlation keys. The manual attack reference remains available on the protected GM path. Do not execute a draft against placeholder stats. Genesys needs a protected native stat binding before a reviewed attack can execute for these four Actors. A profile flagged `gmReviewBeforeBinding` requires a GM to approve its current revision in Adventures. Approval or revocation is local to the GM Vault. Reimport of a changed profile invalidates its previous approval. Reimport older GAP Vault references to populate the review-policy metadata before using protected attacks. Aldern's existing Skinsaw Claws has no draft review requirement after this refresh.

Trueblood Sword's late artifact record, proposed attack and owner-binding contract are private references. The artifact stays dormant until Genesys exposes an authoritative native integration for the real, unique Item instance, its bound wearer and any explicit exception. Tome does not map Brawn-plus-base artifact effects into the fixed-damage private attack endpoint. If an earlier import placed RC11 source data on an ordinary Actor, the new importer reports that Actor for review and keeps its UUID. It does not create a replacement.

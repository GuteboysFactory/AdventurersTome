# Adventurer's Tome 2.1.34-qa.1 — Genesys preview

In a Genesys VTT test world, open **Tome → Import & Export → Import Adventure (GAP)**. Preview a `.gap` or source ZIP, then choose **Import GM brief** on a reviewed encounter. It creates a private GM journal entry. Reimporting the same encounter reuses that entry. This build imports encounter briefs, map references and participant lists. Native scenes, map uploads, Actor sheets and minion setup remain pending.

The optional Relationships API v1 bridge reads viewer-authorized relations and opens their cards when Genesys supplies its provider. The bridge and GAP UI are enabled only in the `genesys-vtt` system.

Target test builds are Foundry 13.351 and 14.371. Automated Tome tests and both GAP file variants were checked locally. End-to-end testing with the native Genesys provider and GM/player accounts remains pending.

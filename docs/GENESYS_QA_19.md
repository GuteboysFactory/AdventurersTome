# Adventurer’s Tome 2.1.34-qa.19

This Genesys preview imports RC10 Biography and Creature Lore into the importing GM's Private Vault. It shows the profile in Tome and exposes it to the Genesys character sheet through the optional `privateCharacterProfileV2` capability.

- Reimport preserves the existing Actor UUID, play state and GM edits.
- The full RC10 package preview resolves 215 profiles, 1,006 private fields and 16 unrevealed player introductions.
- Aldern's profile import, reimport, Vault lock and access by two player clients passed on Foundry 13.351 and 14.371.
- Player introductions stay in Private Vault. Import reports PARTIAL while recipient-specific Reveal is unavailable.

Install using the manifest attached to this Genesys preview release.

# Adventurer’s Tome 2.1.34-qa.35

RC14 import installs 48 spells for 11 Standard NPCs and monsters in the Genesys spellbook. Reimport assigns a compatible rules profile where needed and fills missing or zero magic ranks from the reviewed data. It preserves positive ranks, existing spells, Actor IDs and play state.

Dorella Kreeg has Arcana 4 and five castable spells in Encounter. Acid Splash remains a manual entry with its acid energy type preserved for future Genesys runtime support.

Verified with RC14 reimports and a Mage Armor cast from Encounter on Foundry 13.351 and 14.371. All 763 automated tests passed.

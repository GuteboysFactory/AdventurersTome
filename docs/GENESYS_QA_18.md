# Adventurer’s Tome 2.1.34-qa.18

This Genesys preview includes the GM Dock performance fix and Private NPC API v1.

- The GM Dock reads the next session number without rebuilding GM Notebook.
- Private GAP attack profiles are stored as GM references in Private Vault. The receipt reports that secure Genesys execution is unavailable.
- On a world copy, reimport with **Repair legacy private attacks in this world copy** selected to archive identifiable previous copies before removing them from shared documents. Review reported conflicts and unlinked token weapons before allowing player access.
- Informational gear-reference notices can accompany PASS. Missing mechanics, blocked records and import failures still produce PARTIAL.

The dock fix was tested on a full RC8 import. The attack repair was tested with five RC9 profiles on Foundry 14.371 with Genesys 2042, using a GM and two player accounts. Secure attack execution and a joint Reveal test remain open.

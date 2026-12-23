# Adventurer’s Tome 2.1.34-qa.32

RC14 import reconciles 331 reviewed attack entries with the current Genesys profile and loadout. Reimport the same GAP file to add the approved natural attacks while preserving Actor UUIDs, existing Items and play state.

- Standard weapons use the existing Genesys combat flow. Unarmed checks use Genesys’s built-in action. Unresolved loadout choices and private source rules remain GM references.
- The GM can activate the approved combat phase in Adventures after it is revealed in play. The existing Actor and stable phase Item are reused.
- Proven on Foundry 13.351 and 14.371 with Genesys 0.1.2050-qa.2, including native attack resolution, repeat import, and recipient-scoped Reveal. The detailed GM reconciliation report is available from the import receipt.

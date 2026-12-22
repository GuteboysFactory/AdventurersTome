# Adventurer’s Tome 2.1.34-qa.24

- Adds a dedicated Gute reference import for the frozen Rise of the Runelords RC14 package. In a separate Genesys test world, open Import & Export, preview the GAP, then select **Import Gute test profile**. Keep the Private Vault unlocked.
- Creates a standard Genesys NPC with the Nemesis rules role. Family Sword has fixed base damage 6. The shield and armor contribute to Genesys equipment handling without applying their initial bonuses twice.
- Keeps the encounter preparation and introduction in Private Vault. Reimport of this reference preserves the Actor and Item identities, wounds, strain and current equipment state. If the destination UUID already belongs to an older Actor, the reference import stops.
- Blocks full RC12–RC14 installation before any world writes through the legacy installer. This QA checkpoint covers Gute only. Full campaign import, recipient Reveal, GM maps and reward claims are pending.

Verified on Foundry 13.351 and 14.371 with Genesys 0.1.2050-qa.2, including native attacks, damage application, shield changes, reimport and visibility checks with two player clients per version.

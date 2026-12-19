# Adventurer’s Tome 2.1.34-qa.21

- Campaign Tools opens without building the world catalog, and the GM Notebook reads its notes from one Vault snapshot. In the 917-journal Foundry 14.371 test, opening Campaign Tools went from about nine seconds to 0.43 seconds with the same note counts.
- GAP import can update Campaign Info when the GM opts in. RC10 supplies the campaign title. Additional text requires explicitly public package metadata and appears in the preview.
- The optional `privateAttackV1` bridge is off by default. For joint QA on a world copy, turn on **Test private Genesys attacks** in Tome and **Private attacks · QA only** in Genesys. The manual GM reference remains available.
- Aldern's Skinsaw Claws was authorized on Foundry 13.351 and 14.371 with Genesys 2048 QA.2. The test covered fixed damage, Genesys weapon conversion, Vault lock revocation and player denial. Full roll execution, receipt recovery and result presentation remain joint QA work.

Install this Genesys preview using its versioned manifest.

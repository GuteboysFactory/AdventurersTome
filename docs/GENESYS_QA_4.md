# Adventurer's Tome 2.1.34-qa.4 — GAP import

Genesys GAP import now reads archives in slices and accepts files up to 512 MiB. It supports both GAP checksum manifest formats. If a source ZIP omits assets, select the complete GAP package.

Encounters are grouped into their chapters in Campaign Tools → Adventures. Reimporting updates chapter assignments while preserving encounter briefs and existing side tracks.

Verified with the actual Rise of the Runelords v0.3.0 GAP in Foundry 13.351. The import grouped 79 encounters into six chapters, and reimport preserved an existing side track. End-to-end verification on Foundry 14.371 is pending.

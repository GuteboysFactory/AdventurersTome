# Adventurer’s Tome 2.1.34-qa.22

- GAP RC11 adds 13 private Trueblood story beats in Adventures with links to their existing encounters. Six updated GM guides and nine images stay in Private Vault.
- Four private NPCs use neutral Foundry Actor documents with stable UUIDs. Their names and draft stats are available to the GM through the Vault. Reimport keeps the Actor identity, play state, and GM edits.
- The seven draft attacks require GM review of the current source revision. Older private attack notes need a reimport to acquire review metadata. Aldern’s Skinsaw Claws remains eligible for the existing QA path.
- RC11 reports PARTIAL while the protected Genesys runtime binding is pending. The four placeholders cannot execute protected attacks against placeholder stats. Trueblood Sword remains a private reference until Genesys can verify the specific item and bearer.

The RC10 → RC11 → reimport check reused 312 encounters. A focused live test on Foundry 13.351 and 14.371 with Genesys 0.1.2049-qa.3 verified the GM view, artwork storage, reimport and access by two player clients.

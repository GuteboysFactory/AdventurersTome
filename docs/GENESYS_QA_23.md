# Adventurer’s Tome 2.1.34-qa.23

- Includes the RC11 import changes from the local QA.22 build. Trueblood story beats, GM guides and artwork stay in Private Vault. The four protected NPCs keep stable Actor UUIDs and retain play state on reimport.
- Reimport RC11, then use Campaign Tools → Adventures to approve the starting stats and review each of the seven private attacks and its equipment state. Undrawn weapons stay unavailable until the GM records them as equipped. A changed source profile requires another review.
- Genesys 0.1.2050-qa.1 can use the approved fixed damage and skill profile against an ordinary target. Enable the private-attack QA setting in Tome and Genesys in a test world. Aldern’s V1 flow remains available.

Verified with Genesys 0.1.2050-qa.1 on Foundry 13.351 and 14.371. The install and approval flow, seven profiles, Genesys acceptance of the approved sword profile and player access checks passed. Full damage application in combat remains to be verified. RC11 stays PARTIAL while private defense, resources and Trueblood Sword binding are pending.

# Adventurer’s Tome 2.1.34-qa.38

Drop an image directly in Token Builder or pass a browser file through `tokenBuilder.open(actor, { portrait: true, file })`. The image stays available when switching between Character portrait and Map token.

Scenes and Compact scenes now live in Tome Dock. Shift + M opens Scenes and focuses its search field.

Scene controls and the shortcut were verified in Genesys on Foundry 13.351 and 14.371. On 14.371, a player with Actor ownership and upload permission saved a portrait via the API and a map token via drag and drop. Both crops were retained. All 767 automated tests passed.

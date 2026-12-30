// Changing these settings deals a new shoe and resets the table. //
export const RESET_SETTINGS = ["deckCount", "includeCutCard", "dealerHoleBehaviour", "blackJackOnSplit",
  "dealerDrawsOnceOn21", "dealerDrawsOnPlayerBlackjack", "dealerDrawsOnPlayerBust", "blackjackPaysImmediately", "maxSplitHands",
  "dealerHitsSoft17", "blackjackPayout", "doubleOn", "doubleAfterSplit", "resplitAces", "hitSplitAces", "noHoleCardLoss", "surrender", "insurance", "splitDeal"];

// Allowed ranges for number settings (the Settings page uses them too). maxSplitHands 0 = unlimited.
export const SETTING_RANGES = { handSpots: [1, 3], deckCount: [1, 8], playTimeout: [250, 5000], maxSplitHands: [2, 4], autoDealDelay: [0, 10000], soundVolume: [0, 100] };

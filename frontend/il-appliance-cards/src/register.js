/* ------------------------------------------------------------------ */
/* Card picker registration                                            */
/* ------------------------------------------------------------------ */
window.customCards = window.customCards || [];
for (const card of IL_CARDS) if (!window.customCards.some((c) => c.type === card.type)) window.customCards.push(card);
console.info(`%c IL-APPLIANCE-CARDS %c v${IL_VERSION} `,
  "color:#fff;background:#9c7ce8;font-weight:700;border-radius:3px 0 0 3px",
  "color:#9c7ce8;background:#fff;font-weight:700;border-radius:0 3px 3px 0");

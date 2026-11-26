/**
 * A text as one sentence: trailing full stops and spaces removed, exactly one full stop added
 * (item 19: "attack.."; the lab: a script's last output line ran into the next sentence,
 * "... 5% / The guest was rolled back", D-164).
 */
export const sentence = (s: string) => `${s.trim().replace(/[.\s]+$/, '')}.`;

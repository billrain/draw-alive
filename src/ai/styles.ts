/**
 * Beautify styles the user can pick per upload. All three have been
 * validated against Qwen-Image-Edit:
 *
 *  - refine:    cleanup only; the child must recognize their own drawing
 *  - storybook: polished picture-book redraw, same creature and colors
 *  - photo:     photorealistic render guided by the drawing's pose/colors
 *
 * Scenes may override any of these with theme-flavored wording via
 * `Scene.aiPrompts`; these are the generic fallbacks.
 */

export type BeautifyStyle = "refine" | "storybook" | "photo";

export const DEFAULT_STYLE_PROMPTS: Record<BeautifyStyle, string> = {
  refine:
    "Clean up and refine this child's drawing while preserving it exactly. " +
    "Keep the original outline, shapes, proportions, pose, colors and composition " +
    "unchanged — every element stays in the same position. Only smooth the existing " +
    "lines, make the coloring more even, and add very soft shading. Keep the " +
    "hand-drawn children's picture-book charm. Plain solid white background. " +
    "Do not redraw or reinterpret the subject, and do not add or remove any body " +
    "parts, objects, characters, or text.",

  storybook:
    "Redraw this child's drawing as a polished children's picture-book " +
    "illustration: clean smooth line art, soft cel shading, vibrant colors. " +
    "Keep the same subject with the same shapes, proportions, pose and color " +
    "pattern as the original drawing. Plain solid white background. " +
    "Do not add any new objects, characters, or text.",

  photo:
    "Turn this child's drawing into a photorealistic photograph of the real " +
    "animal or object it depicts: keep the species and identity suggested by the " +
    "drawing, and match its pose, orientation, proportions and color pattern. " +
    "Render realistic natural textures and lighting. Plain solid pure white " +
    "background, no other objects, no text.",
};

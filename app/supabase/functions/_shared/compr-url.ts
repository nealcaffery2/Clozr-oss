// A photo served by an underwriting app's own proxy: /api/photo with a lead id.
// The token on it rotates, so the lead id and position name the shot.
const COMPR_PHOTO = /^https:\/\/[^/?#]+\/api\/photo\?(?:[^#]*&)?lead_id=/i;

export function isComprPhotoUrl(url: string): boolean {
  return COMPR_PHOTO.test(url);
}

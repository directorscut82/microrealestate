// the types of albumPictures.js, for the e2e spec that builds its PDF from the same pictures
export const FRONT: string;
export const BACK: string;
export const BACK2: string;
export function albumPictures(): { front: Buffer; back: Buffer; back2: Buffer };

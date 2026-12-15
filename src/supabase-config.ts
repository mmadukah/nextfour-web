// Where the browser talks to the app's Supabase project, for the pages that
// need a signed-in player (/book). Read at build time.
//
//   PUBLIC_SUPABASE_URL       defaults to the origin of DIRECTORY_URL, which
//                             CI already has (the web-directory function
//                             lives on the same project).
//   PUBLIC_SUPABASE_ANON_KEY  the project's anon (publishable) key: the same
//                             one every copy of the app ships with. It only
//                             reaches what row level security lets anyone
//                             reach.
//
// When either is missing the page falls back to "Open in the app".

function directoryOrigin(): string | null {
  const dir = process.env.DIRECTORY_URL;
  if (!dir) return null;
  try {
    return new URL(dir).origin;
  } catch {
    return null;
  }
}

export const SUPABASE_URL: string | null =
  process.env.PUBLIC_SUPABASE_URL || directoryOrigin();

export const SUPABASE_ANON_KEY: string | null =
  process.env.PUBLIC_SUPABASE_ANON_KEY || null;

// The fixed release source, and what a legal reference to it looks like.
//
// Everything the updater touches about "where code comes from" is decided here,
// before git is invoked. Nothing in this module runs a command; it only decides
// whether the update manager is allowed to compose one.
//
// The rule is an exact match on the repository URL and a strict pattern on the
// ref. Lookalike URLs are the interesting failure: `github.com/meistro57/StageMind.git`
// and `github.com/meistro57/StageMind-evil.git` differ by six characters, and
// `https://github.com/meistro57/StageMind.git@evil.com/x` is a different host
// that a naive `includes()` check would happily accept.

/** The one source this updater will ever fetch from. */
export const TRUSTED_REPO = 'https://github.com/meistro57/StageMind.git';

/** Owner/repo, for reporting without embedding credentials or odd paths. */
export const TRUSTED_SLUG = 'meistro57/StageMind';

export type SourceProblem =
  | 'not_trusted_repo'
  | 'bad_ref'
  | 'ref_starts_with_dash'
  | 'unsafe_character';

/**
 * Normalise a URL for comparison only.
 *
 * We do NOT try to "clean up" arbitrary URLs and then trust the result: that is
 * how `.git` suffixes and trailing slashes become a bypass. We accept exactly
 * the canonical form and one well-known equivalent (with a trailing slash
 * removed), and reject everything else. Case is NOT normalised, because GitHub
 * paths are case-insensitive but a lookalike host is not.
 */
export function isTrustedRepo(url: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed === TRUSTED_REPO) return true;
  // `.git` is optional in git's own syntax; accept the one equivalent form.
  if (trimmed === TRUSTED_REPO.replace(/\.git$/, '')) return true;
  return false;
}

/**
 * A ref is either the branch `main`, or a tag of the form `v1.2.3`.
 *
 * Deliberately narrow. Not `feature/*`, not a SHA (a SHA is fine for review but
 * an update should move to a released, named point), and never anything that
 * could be read by git as an option.
 */
export function checkRef(ref: unknown): SourceProblem | null {
  if (typeof ref !== 'string') return 'bad_ref';
  if (ref.startsWith('-')) return 'ref_starts_with_dash';
  if (ref === 'main') return null;
  if (/^v\d+\.\d+\.\d+$/.test(ref)) return null;
  // A ref containing bytes git could reinterpret as a path, option, or refspec.
  if (/[\s~^:?*[\\\u0000-\u001f]/.test(ref)) return 'unsafe_character';
  return 'bad_ref';
}

/** Combined check used by the route layer before anything is queued. */
export function checkSource(repo: unknown, ref: unknown): SourceProblem | null {
  if (!isTrustedRepo(String(repo ?? ''))) return 'not_trusted_repo';
  return checkRef(ref);
}

export function sourceProblemMessage(problem: SourceProblem): string {
  switch (problem) {
    case 'not_trusted_repo':
      return `Updates are fetched only from ${TRUSTED_REPO}.`;
    case 'bad_ref':
      return 'Ref must be main or a vX.Y.Z tag.';
    case 'ref_starts_with_dash':
      return 'Ref must not begin with a dash.';
    case 'unsafe_character':
      return 'Ref contains characters that are not valid in a ref.';
  }
}

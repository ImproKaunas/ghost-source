import type { Post } from '@tryghost/admin-x-framework/api/posts';

/**
 * RSVP data model (local fork feature): event posts are tagged #rsvp and keep
 * their settings as JSON in `posts_meta.frontmatter` under the `rsvp` key.
 * The API flattens posts_meta onto the post resource, so every post read and
 * browse response carries `frontmatter` even though the framework's Post type
 * does not declare it. Registrations themselves live in the `rsvp` table,
 * served by the staff endpoints in use-rsvp.ts.
 */
export type RsvpPost = Post & { frontmatter?: string | null };

export interface RsvpSettings {
  /** Maximum attendees (the sum of registration parties); unset means unlimited. */
  capacity?: number | string;
  /** Largest single registration a member may make; unset means 1 (no companions). */
  maxParty?: number | string;
  /** Attendee label, the email-targeting projection; unset means the default `rsvp:<slug>`. */
  label?: string;
}

export function parseRsvpSettings(post: RsvpPost): RsvpSettings {
  try {
    const frontmatter = JSON.parse(post.frontmatter || '{}') as { rsvp?: RsvpSettings };
    return { ...frontmatter.rsvp };
  } catch {
    return {};
  }
}

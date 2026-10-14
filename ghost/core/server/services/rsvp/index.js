const logging = require('@tryghost/logging');
const models = require('../../models');
const db = require('../../data/db');
const { memberAvatarImage } = require('../members/member-avatar');

// RSVP (local fork feature): members register to event posts (posts tagged
// #rsvp). Registrations live in the `rsvp` table, one row per member per
// post; `party` is the seats the registration fills (see schema.js). The
// member label named after the event (`rsvp:<post-slug>` unless overridden
// by frontmatter) is kept in sync as a write-through projection, purely so
// attendees stay bulk-emailable with a label filter — the table is the
// source of truth, and a drifted label breaks nothing but an email list.
//
// Consumed by the member-facing frontend app (frontend/apps/rsvp) and the
// staff admin endpoint (api/endpoints/rsvp.js).

const LABEL_PREFIX = 'rsvp:';
// Hard ceiling on a registration: the member plus nine companions.
const MAX_PARTY = 10;

/**
 * Check if RSVP functionality is enabled for a post
 */
async function isRsvpEnabled(post) {
  const result = await db
    .knex('posts_tags')
    .join('tags', 'posts_tags.tag_id', 'tags.id')
    .where('posts_tags.post_id', post.id)
    .andWhere('tags.slug', 'hash-rsvp')
    .count('tags.id as count')
    .first();

  return Number(result && result.count) > 0;
}

function toCount(value, fallback) {
  // Settings written through the Admin API arrive as numbers, but scripted
  // frontmatter has carried strings — accept both.
  const parsed = parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * Get RSVP settings for a post: `{rsvp: {capacity, maxParty, label}}` from
 * posts_meta.frontmatter over the defaults (unlimited capacity, single-seat
 * registrations, `rsvp:<post-slug>` label).
 */
async function getSettings(post) {
  const defaults = {
    capacity: -1,
    maxParty: 1,
    label: `${LABEL_PREFIX}${post.get('slug')}`,
  };

  const data = await db.knex('posts_meta').select('frontmatter').where('post_id', post.id).first();

  if (!data || !data.frontmatter) {
    return defaults;
  }

  try {
    const settings = { ...defaults, ...(JSON.parse(data.frontmatter).rsvp || {}) };
    settings.capacity = toCount(settings.capacity, -1);
    settings.maxParty = Math.min(Math.max(toCount(settings.maxParty, 1), 1), MAX_PARTY);
    return settings;
  } catch (error) {
    logging.error(`Error parsing frontmatter JSON in post ${post.id}:`, error);
    return defaults;
  }
}

/**
 * Seats taken on an event: the sum of registration parties.
 */
async function getAttendeeCount(postId) {
  const result = await db.knex('rsvp').where('post_id', postId).sum('party as attendees').first();
  return Number(result && result.attendees) || 0;
}

/**
 * The member's registration row for the event, or undefined.
 */
async function getRegistration(postId, memberId) {
  return db.knex('rsvp').where({ post_id: postId, member_id: memberId }).first();
}

/**
 * Make the member's label membership match their registration state. The
 * label is a projection for email targeting; failures are logged, never
 * propagated, so a label hiccup cannot fail a registration.
 */
async function syncLabel(memberId, labelName, shouldHave) {
  try {
    const member = await models.Member.findOne({ id: memberId }, { withRelated: ['labels'] });
    if (!member) {
      return;
    }
    const labels = member.related('labels').toJSON();
    const has = labels.some((label) => label.name === labelName);

    if (shouldHave && !has) {
      let label = await models.Label.findOne({ name: labelName });
      if (!label) {
        label = await models.Label.add({ name: labelName, created_by: 'system' });
      }
      await models.Member.edit({ labels: [...labels, label.toJSON()] }, { id: memberId });
    } else if (!shouldHave && has) {
      await models.Member.edit(
        { labels: labels.filter((label) => label.name !== labelName) },
        { id: memberId },
      );
    }
  } catch (error) {
    logging.warn(`Unable to sync rsvp label ${labelName} for member ${memberId}: ${error.message}`);
  }
}

/**
 * Register the member for the event (or resize their registration),
 * enforcing capacity. Runs in a transaction with the post row as the
 * mutex, so concurrent registrations cannot oversell the last seats.
 *
 * @returns {Promise<{created: boolean, party: number}|{full: true, remaining: number}>}
 *   `remaining` is the seats available to this registration (the member's
 *   own current seats are theirs to re-spend).
 */
async function register(post, memberId, settings, party) {
  const result = await db.knex.transaction(async (transacting) => {
    await transacting('posts').where('id', post.id).forUpdate().select('id');

    const rows = await transacting('rsvp')
      .where('post_id', post.id)
      .select('id', 'member_id', 'party');
    const existing = rows.find((row) => row.member_id === memberId);
    const othersSeats = rows
      .filter((row) => row !== existing)
      .reduce((sum, row) => sum + row.party, 0);

    if (settings.capacity !== -1 && othersSeats + party > settings.capacity) {
      return { full: true, remaining: Math.max(settings.capacity - othersSeats, 0) };
    }

    if (existing) {
      if (existing.party !== party) {
        await models.Rsvp.edit({ party }, { id: existing.id, transacting });
      }
      return { created: false, party };
    }

    await models.Rsvp.add({ post_id: post.id, member_id: memberId, party }, { transacting });
    return { created: true, party };
  });

  if (!result.full) {
    await syncLabel(memberId, settings.label, true);
  }
  return result;
}

/**
 * Set a registration's party without a capacity check (staff override;
 * party 0 is a "ghost attendance" that gets email but fills no seat).
 * Creates the registration when there is none.
 */
async function setRegistration(post, memberId, settings, party) {
  const existing = await getRegistration(post.id, memberId);

  if (existing) {
    if (existing.party !== party) {
      await models.Rsvp.edit({ party }, { id: existing.id });
    }
  } else {
    await models.Rsvp.add({ post_id: post.id, member_id: memberId, party });
  }

  await syncLabel(memberId, settings.label, true);
  return { created: !existing, party };
}

/**
 * Remove the member's registration. Deletes the row outright — the
 * members_feedback trail is the only history.
 *
 * @returns {Promise<{removed: boolean}>}
 */
async function removeRegistration(post, memberId, settings) {
  const existing = await getRegistration(post.id, memberId);
  if (!existing) {
    return { removed: false };
  }

  await models.Rsvp.destroy({ id: existing.id });
  await syncLabel(memberId, settings.label, false);
  return { removed: true };
}

/**
 * The event's registrations with their members, oldest first — the admin
 * roster.
 */
async function getRoster(postId) {
  const rows = await db
    .knex('rsvp')
    .join('members', 'members.id', 'rsvp.member_id')
    .where('rsvp.post_id', postId)
    .orderBy('rsvp.created_at', 'asc')
    .select(
      'rsvp.id',
      'rsvp.member_id',
      'rsvp.party',
      'rsvp.created_at',
      'rsvp.updated_at',
      'members.name',
      'members.email',
      'members.note',
      'members.last_seen_at',
    );

  return rows.map((row) => ({
    id: row.id,
    party: row.party,
    created_at: row.created_at,
    updated_at: row.updated_at,
    member: {
      id: row.member_id,
      name: row.name,
      email: row.email,
      note: row.note,
      last_seen_at: row.last_seen_at,
      avatar_image: memberAvatarImage(row.email),
    },
  }));
}

module.exports = {
  LABEL_PREFIX,
  MAX_PARTY,
  isRsvpEnabled,
  getSettings,
  getAttendeeCount,
  getRegistration,
  register,
  setRegistration,
  removeRegistration,
  getRoster,
  syncLabel,
};

const errors = require('@tryghost/errors');
const models = require('../../models');
const rsvpService = require('../../services/rsvp');

// Staff management of event registrations (local fork feature): the roster
// behind the admin RSVP screens, plus per-member size overrides — including
// size 0, a "ghost attendance" that gets event email but fills no seat —
// and removals. Member self-service goes through the public frontend app
// (frontend/apps/rsvp) instead, which enforces capacity.

async function loadPost(frame) {
  const post = await models.Post.findOne({ id: frame.options.post_id });
  if (!post) {
    throw new errors.NotFoundError({ message: 'Post not found.' });
  }
  return post;
}

async function loadMember(frame) {
  const member = await models.Member.findOne({ id: frame.options.member_id });
  if (!member) {
    throw new errors.NotFoundError({ message: 'Member not found.' });
  }
  return member;
}

// standard Ghost body shape: {rsvp: [{size}]}
function requestedSize(frame) {
  const row = Array.isArray(frame.data.rsvp) ? frame.data.rsvp[0] : frame.data.rsvp;
  const size = row ? row.size : undefined;
  if (!Number.isInteger(size) || size < 0 || size > rsvpService.MAX_SIZE) {
    throw new errors.ValidationError({
      message: `size must be an integer between 0 and ${rsvpService.MAX_SIZE}.`,
    });
  }
  return size;
}

/** @type {import('@tryghost/api-framework').Controller} */
const controller = {
  docName: 'rsvp',

  browse: {
    headers: {
      cacheInvalidate: false,
    },
    options: ['post_id'],
    validation: {
      options: {
        post_id: { required: true },
      },
    },
    permissions: {
      docName: 'members',
      method: 'browse',
    },
    async query(frame) {
      const post = await loadPost(frame);
      const registrations = await rsvpService.getRoster(post.id);

      return {
        data: registrations,
        meta: {
          registrations: registrations.length,
          attendees: registrations.reduce((sum, registration) => sum + registration.size, 0),
        },
      };
    },
  },

  edit: {
    headers: {
      cacheInvalidate: false,
    },
    options: ['post_id', 'member_id'],
    validation: {
      options: {
        post_id: { required: true },
        member_id: { required: true },
      },
    },
    permissions: {
      docName: 'members',
      method: 'edit',
    },
    async query(frame) {
      const size = requestedSize(frame);
      const post = await loadPost(frame);
      const member = await loadMember(frame);

      const settings = await rsvpService.getSettings(post);
      await rsvpService.setRegistration(post, member.id, settings, size);
      return rsvpService.getRegistration(post.id, member.id);
    },
  },

  destroy: {
    statusCode: 204,
    headers: {
      cacheInvalidate: false,
    },
    options: ['post_id', 'member_id'],
    validation: {
      options: {
        post_id: { required: true },
        member_id: { required: true },
      },
    },
    permissions: {
      docName: 'members',
      method: 'edit',
    },
    async query(frame) {
      const post = await loadPost(frame);
      const settings = await rsvpService.getSettings(post);
      await rsvpService.removeRegistration(post, frame.options.member_id, settings);
    },
  },
};

module.exports = controller;

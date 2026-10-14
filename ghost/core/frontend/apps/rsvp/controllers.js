const logging = require('@tryghost/logging');
const models = require('../../../server/models');
const service = require('../../../server/services/rsvp');
const constants = require('./constants');

// Every response carries the full state the theme client renders from:
// the event's capacity situation and the member's registration.
async function buildResponse(post, member, settings, registration) {
  const attendees = await service.getAttendeeCount(post.id);
  const isLimited = settings.capacity !== -1;
  const remaining = isLimited ? Math.max(settings.capacity - attendees, 0) : null;

  return {
    event: {
      id: post.id,
      title: post.get('title'),
      slug: post.get('slug'),
      capacity: {
        isLimited,
        isFull: isLimited && remaining < 1,
        remaining,
      },
      maxParty: settings.maxParty,
    },
    member: {
      email: member.email,
    },
    rsvp: registration
      ? { registered: true, party: registration.party }
      : { registered: false, party: null },
  };
}

// The feedback rows are an activity trace on the member timeline; losing
// one must not fail the registration it describes.
async function recordFeedback(req, score) {
  try {
    await models.MemberFeedback.add({
      member_id: req.member.id,
      post_id: req.post.id,
      score,
      created_at: new Date(),
    });
  } catch (error) {
    logging.warn(`Unable to record rsvp feedback for member ${req.member.id}: ${error.message}`);
  }
}

async function getRsvp(req, res) {
  const settings = await service.getSettings(req.post);
  const registration = await service.getRegistration(req.post.id, req.member.id);

  res.json(await buildResponse(req.post, req.member, settings, registration));
}

async function addRsvp(req, res) {
  const settings = await service.getSettings(req.post);
  const party = req.body && req.body.party !== undefined ? req.body.party : 1;

  if (!Number.isInteger(party) || party < 1 || party > settings.maxParty) {
    return res.status(400).json({
      error: 'Invalid party',
      message: `Party size must be between 1 and ${settings.maxParty}.`,
    });
  }

  const result = await service.register(req.post, req.member.id, settings, party);

  if (result.full) {
    return res.status(400).json({
      error: 'Capacity reached',
      message: 'Event is full.',
      remaining: result.remaining,
    });
  }

  if (result.created) {
    await recordFeedback(req, constants.FEEDBACK_SCORE.RSVP_ADDED);
  }

  res.json(await buildResponse(req.post, req.member, settings, { party: result.party }));
}

async function removeRsvp(req, res) {
  const settings = await service.getSettings(req.post);
  const result = await service.removeRegistration(req.post, req.member.id, settings);

  if (result.removed) {
    await recordFeedback(req, constants.FEEDBACK_SCORE.RSVP_REMOVED);
  }

  res.json(await buildResponse(req.post, req.member, settings, null));
}

function controller(fn) {
  return async function handle(req, res) {
    try {
      await fn(req, res);
    } catch (error) {
      logging.error(`RSVP request failed for post ${req.post && req.post.id}:`, error);
      res.status(500).json({
        error: 'Server error',
        message: 'Unable to process RSVP request.',
      });
    }
  };
}

module.exports = {
  getRsvp: controller(getRsvp),
  addRsvp: controller(addRsvp),
  removeRsvp: controller(removeRsvp),
};

const assert = require('assert/strict');
const ObjectId = require('bson-objectid').default;
const { agentProvider, fixtureManager } = require('../../../utils/e2e-framework');
const DataGenerator = require('../../../utils/fixtures/data-generator');
const models = require('../../../../core/server/models');
const knex = require('../../../../core/server/data/db').knex;
const service = require('../../../../core/server/services/rsvp');

async function createPost(data = {}) {
  const post = DataGenerator.forKnex.createPost({ email_recipient_filter: 'all', ...data });
  await knex('posts').insert(post);
  return models.Post.findOne({ id: post.id });
}

async function tagAsRsvp(post) {
  let tag = await models.Tag.findOne({ slug: 'hash-rsvp' });
  if (!tag) {
    tag = await models.Tag.add({ name: '#rsvp' });
  }
  await knex('posts_tags').insert({
    id: ObjectId().toHexString(),
    post_id: post.id,
    tag_id: tag.id,
    sort_order: 0,
  });
}

async function setFrontmatter(post, frontmatter) {
  await knex('posts_meta').insert({
    id: ObjectId().toHexString(),
    post_id: post.id,
    frontmatter,
  });
}

async function createMember(email) {
  const member = await models.Member.add({
    email,
    name: email.split('@')[0],
    email_disabled: false,
  });
  return member.toJSON();
}

async function memberLabelNames(memberId) {
  const member = await models.Member.findOne({ id: memberId }, { withRelated: ['labels'] });
  return member
    .related('labels')
    .toJSON()
    .map((label) => label.name);
}

describe('RSVP Service', function () {
  beforeAll(async function () {
    await agentProvider.getAdminAPIAgent();
    await fixtureManager.init();
  });

  describe('isRsvpEnabled', function () {
    it('is true for posts tagged #rsvp and false otherwise', async function () {
      const rsvpPost = await createPost({ slug: 'rsvp-enabled-post' });
      await tagAsRsvp(rsvpPost);
      const plainPost = await createPost({ slug: 'plain-post' });

      assert.equal(await service.isRsvpEnabled(rsvpPost), true);
      assert.equal(await service.isRsvpEnabled(plainPost), false);
    });
  });

  describe('getSettings', function () {
    it('returns defaults when the post has no frontmatter', async function () {
      const post = await createPost({ slug: 'no-frontmatter-post' });

      assert.deepEqual(await service.getSettings(post), {
        capacity: -1,
        maxParty: 1,
        label: 'rsvp:no-frontmatter-post',
      });
    });

    it('merges rsvp frontmatter over the defaults, accepting stringly numbers', async function () {
      const post = await createPost({ slug: 'frontmatter-post' });
      // scripted frontmatter (tools/) writes capacity as a string
      await setFrontmatter(post, JSON.stringify({ rsvp: { capacity: '12', maxParty: 3 } }));

      assert.deepEqual(await service.getSettings(post), {
        capacity: 12,
        maxParty: 3,
        label: 'rsvp:frontmatter-post',
      });
    });

    it('honours any maxParty the frontmatter sets, clamping only below 1', async function () {
      const bigParty = await createPost({ slug: 'big-party-post' });
      await setFrontmatter(bigParty, JSON.stringify({ rsvp: { maxParty: 99 } }));
      assert.equal((await service.getSettings(bigParty)).maxParty, 99);

      const noParty = await createPost({ slug: 'no-party-post' });
      await setFrontmatter(noParty, JSON.stringify({ rsvp: { maxParty: 0 } }));
      assert.equal((await service.getSettings(noParty)).maxParty, 1);
    });

    it('falls back to defaults on malformed frontmatter JSON', async function () {
      const post = await createPost({ slug: 'broken-frontmatter-post' });
      await setFrontmatter(post, '{not valid json');

      assert.deepEqual(await service.getSettings(post), {
        capacity: -1,
        maxParty: 1,
        label: 'rsvp:broken-frontmatter-post',
      });
    });
  });

  describe('registration lifecycle', function () {
    it('registers, resizes and cancels against the real DB, syncing the label', async function () {
      const post = await createPost({ slug: 'lifecycle-event' });
      const member = await createMember('lifecycle@example.com');
      const settings = await service.getSettings(post);

      assert.equal(await service.getRegistration(post.id, member.id), undefined);
      assert.equal(await service.getAttendeeCount(post.id), 0);

      // register
      let result = await service.register(post, member.id, settings, 1);
      assert.deepEqual(result, { created: true, party: 1 });
      assert.equal((await service.getRegistration(post.id, member.id)).party, 1);
      assert.equal(await service.getAttendeeCount(post.id), 1);
      assert.ok((await memberLabelNames(member.id)).includes('rsvp:lifecycle-event'));

      // resize (idempotent registration with a new party size)
      result = await service.register(post, member.id, settings, 3);
      assert.deepEqual(result, { created: false, party: 3 });
      assert.equal((await service.getRegistration(post.id, member.id)).party, 3);
      assert.equal(await service.getAttendeeCount(post.id), 3);

      // cancel deletes the row outright and drops the label
      assert.deepEqual(await service.removeRegistration(post, member.id, settings), {
        removed: true,
      });
      assert.equal(await service.getRegistration(post.id, member.id), undefined);
      assert.equal(await service.getAttendeeCount(post.id), 0);
      assert.ok(!(await memberLabelNames(member.id)).includes('rsvp:lifecycle-event'));
      // the label itself survives as an (empty) email-targeting handle
      assert.ok(await models.Label.findOne({ name: 'rsvp:lifecycle-event' }));

      // cancelling again is a no-op
      assert.deepEqual(await service.removeRegistration(post, member.id, settings), {
        removed: false,
      });
    });

    it('enforces capacity against the sum of sizes', async function () {
      const post = await createPost({ slug: 'capacity-event' });
      await setFrontmatter(post, JSON.stringify({ rsvp: { capacity: 5, maxParty: 5 } }));
      const settings = await service.getSettings(post);
      const anna = await createMember('capacity-anna@example.com');
      const bernard = await createMember('capacity-bernard@example.com');

      assert.deepEqual(await service.register(post, anna.id, settings, 3), {
        created: true,
        party: 3,
      });

      // 2 seats left: a party of 3 does not fit, a party of 2 does
      assert.deepEqual(await service.register(post, bernard.id, settings, 3), {
        full: true,
        remaining: 2,
      });
      assert.deepEqual(await service.register(post, bernard.id, settings, 2), {
        created: true,
        party: 2,
      });
      assert.equal(await service.getAttendeeCount(post.id), 5);

      // a member's own seats are theirs to re-spend: 3 -> 2 is fine,
      // growing past the free seats is not
      assert.deepEqual(await service.register(post, anna.id, settings, 2), {
        created: false,
        party: 2,
      });
      assert.deepEqual(await service.register(post, anna.id, settings, 4), {
        full: true,
        remaining: 3,
      });
      assert.equal(await service.getAttendeeCount(post.id), 4);
    });

    it('does not oversell the last seat to concurrent registrations', async function () {
      const post = await createPost({ slug: 'race-event' });
      await setFrontmatter(post, JSON.stringify({ rsvp: { capacity: 1 } }));
      const settings = await service.getSettings(post);
      const first = await createMember('race-1@example.com');
      const second = await createMember('race-2@example.com');

      const results = await Promise.all([
        service.register(post, first.id, settings, 1),
        service.register(post, second.id, settings, 1),
      ]);

      const winners = results.filter((result) => result.created);
      const losers = results.filter((result) => result.full);
      assert.equal(winners.length, 1);
      assert.equal(losers.length, 1);
      assert.equal(await service.getAttendeeCount(post.id), 1);
    });
  });

  describe('staff overrides', function () {
    it('upserts any party without a capacity check, including ghost attendance', async function () {
      const post = await createPost({ slug: 'override-event' });
      await setFrontmatter(post, JSON.stringify({ rsvp: { capacity: 1 } }));
      const settings = await service.getSettings(post);
      const watcher = await createMember('override-watcher@example.com');
      const crowd = await createMember('override-crowd@example.com');

      // ghost attendance: registered (and labelled) but filling no seat
      assert.deepEqual(await service.setRegistration(post, watcher.id, settings, 0), {
        created: true,
        party: 0,
      });
      assert.equal(await service.getAttendeeCount(post.id), 0);
      assert.ok((await memberLabelNames(watcher.id)).includes('rsvp:override-event'));

      // staff may oversell a full event on purpose
      assert.deepEqual(await service.setRegistration(post, crowd.id, settings, 4), {
        created: true,
        party: 4,
      });
      assert.equal(await service.getAttendeeCount(post.id), 4);
    });
  });

  describe('getRoster', function () {
    it('lists registrations with their members, oldest first', async function () {
      const post = await createPost({ slug: 'roster-event' });
      const settings = await service.getSettings(post);
      const early = await createMember('roster-early@example.com');
      const late = await createMember('roster-late@example.com');

      await service.register(post, early.id, settings, 2);
      await service.register(post, late.id, settings, 1);
      // force distinct created_at ordering regardless of clock resolution
      await knex('rsvp')
        .where({ post_id: post.id, member_id: early.id })
        .update({ created_at: new Date(Date.now() - 60000) });

      const roster = await service.getRoster(post.id);
      assert.equal(roster.length, 2);
      assert.equal(roster[0].member.email, 'roster-early@example.com');
      assert.equal(roster[0].party, 2);
      assert.equal(roster[0].member.name, 'roster-early');
      // computed like the members API does (null when Gravatar is privacy-disabled)
      assert.ok('avatar_image' in roster[0].member);
      assert.equal(roster[1].member.email, 'roster-late@example.com');
    });
  });

  describe('label backfill migration', function () {
    it('imports label-based registrations once, honouring label overrides', async function () {
      const migration = require('../../../../core/server/data/migrations/versions/6.70/2026-10-14-20-00-01-backfill-rsvp-from-labels');

      // one event on the default label name, one on a frontmatter override
      const plainPost = await createPost({ slug: 'backfill-plain' });
      await tagAsRsvp(plainPost);
      const overriddenPost = await createPost({ slug: 'backfill-overridden' });
      await tagAsRsvp(overriddenPost);
      await setFrontmatter(
        overriddenPost,
        JSON.stringify({ rsvp: { capacity: 7, label: 'rsvp:backfill-shared' } }),
      );

      const plainLabel = await models.Label.add({ name: 'rsvp:backfill-plain' });
      const sharedLabel = await models.Label.add({ name: 'rsvp:backfill-shared' });
      const one = await createMember('backfill-1@example.com');
      const two = await createMember('backfill-2@example.com');
      await knex('members_labels').insert([
        {
          id: ObjectId().toHexString(),
          member_id: one.id,
          label_id: plainLabel.id,
          sort_order: 0,
        },
        {
          id: ObjectId().toHexString(),
          member_id: one.id,
          label_id: sharedLabel.id,
          sort_order: 0,
        },
        {
          id: ObjectId().toHexString(),
          member_id: two.id,
          label_id: sharedLabel.id,
          sort_order: 0,
        },
      ]);

      await migration.up({ transacting: knex });

      const plainRows = await knex('rsvp').where('post_id', plainPost.id);
      assert.deepEqual(
        plainRows.map((row) => [row.member_id, row.party]),
        [[one.id, 1]],
      );
      const overriddenRows = await knex('rsvp').where('post_id', overriddenPost.id).orderBy('member_id');
      assert.deepEqual(
        overriddenRows.map((row) => row.member_id).sort(),
        [one.id, two.id].sort(),
      );

      // running it again imports nothing new
      await migration.up({ transacting: knex });
      assert.equal((await knex('rsvp').whereIn('post_id', [plainPost.id, overriddenPost.id])).length, 3);
    });
  });
});

const assert = require('node:assert/strict');
const supertest = require('supertest');
const sinon = require('sinon');
const moment = require('moment');
const logging = require('@tryghost/logging');
const testUtils = require('../../utils');
const config = require('../../../core/shared/config');
const models = require('../../../core/server/models');
const { mockManager } = require('../../utils/e2e-framework');
const localUtils = require('./utils');

// improkaunas.lt: see PostEmailHandler.rejectApiKeyNewsletter
describe('Posts API with an API key: newsletters', function () {
  let request;
  let newsletter;

  beforeAll(async function () {
    await localUtils.startGhost();
    request = supertest.agent(config.get('url'));
    await testUtils.initFixtures('api_keys', 'newsletters', 'members:newsletters');
    newsletter = await models.Newsletter.findOne({ status: 'active' });
  });

  beforeEach(function () {
    mockManager.mockMailgun();
    sinon.stub(logging, 'warn');
  });

  afterEach(function () {
    mockManager.restore();
    sinon.restore();
  });

  const authorized = (call) =>
    call
      .set('Authorization', `Ghost ${localUtils.getValidAdminToken('/admin/')}`)
      .set('Origin', config.get('url'));

  async function create(data = {}) {
    const res = await authorized(request.post(localUtils.API.getApiQuery('posts/')))
      .send({ posts: [{ title: 'By a key', ...data }] })
      .expect(201);
    return res.body.posts[0];
  }

  function edit(post, data, query = '') {
    return authorized(request.put(localUtils.API.getApiQuery(`posts/${post.id}/${query}`))).send({
      posts: [{ updated_at: post.updated_at, ...data }],
    });
  }

  async function assertNoEmail(post, status) {
    const saved = await models.Post.findOne({ id: post.id, status: 'all' });
    assert.equal(saved.get('status'), status);
    assert.equal(await models.Email.findOne({ post_id: post.id }), null);
    return saved;
  }

  it('publishes without one', async function () {
    const post = await create();
    await edit(post, { status: 'published' }).expect(200);
    await assertNoEmail(post, 'published');
  });

  for (const name of ['newsletter', '%6eewsletter']) {
    it(`doesn't publish with one, asked for as ${name}`, async function () {
      const post = await create();
      const res = await edit(
        post,
        { status: 'published' },
        `?${name}=${newsletter.get('slug')}`,
      ).expect(403);
      assert.match(JSON.stringify(res.body.errors[0]), /newsletter/);
      const saved = await assertNoEmail(post, 'draft');
      assert.equal(saved.get('newsletter_id'), null);
    });
  }

  for (const status of ['published', 'scheduled']) {
    it(`doesn't create one as ${status} with a newsletter in it`, async function () {
      const published_at = moment()
        .add(status === 'scheduled' ? 1 : -1, 'day')
        .toISOString();
      const fields = { status, published_at, newsletter_id: newsletter.id };
      const query = `?newsletter=${newsletter.get('slug')}`;
      const res = await authorized(request.post(localUtils.API.getApiQuery(`posts/${query}`)))
        .send({
          posts: [
            { title: 'By a key', ...fields, newsletter: { id: newsletter.id, slug: 'weekly' } },
          ],
        })
        .expect(201);
      const saved = await assertNoEmail(res.body.posts[0], status);
      assert.equal(saved.get('newsletter_id'), null);
    });
  }

  it("doesn't schedule with one", async function () {
    const post = await create();
    await edit(
      post,
      { status: 'scheduled', published_at: moment().add(1, 'day').toISOString() },
      `?newsletter=${newsletter.get('slug')}`,
    ).expect(403);
    await assertNoEmail(post, 'draft');
  });

  it("doesn't touch a scheduled one, but can make it a draft", async function () {
    const { id } = await create();
    const at = moment().add(1, 'day').startOf('second');
    // As Ghost Admin does it
    const scheduled = await models.Post.edit(
      { status: 'scheduled', published_at: at.toDate() },
      { id, newsletter: newsletter.get('slug'), context: { internal: true } },
    );
    const post = { id, updated_at: scheduled.get('updated_at').toISOString() };
    assert.equal(scheduled.get('newsletter_id'), newsletter.id);

    const sooner = moment().add(5, 'minutes').toISOString();
    await edit(post, { status: 'scheduled', published_at: sooner }).expect(403);
    await edit(post, { published_at: sooner }).expect(403);
    await edit(post, { title: 'Something else' }).expect(403);
    await edit(post, { status: 'published' }).expect(403);
    const saved = await assertNoEmail(post, 'scheduled');
    assert.equal(saved.get('title'), 'By a key');
    assert.equal(moment(saved.get('published_at')).toISOString(), at.toISOString());

    await edit(post, { status: 'draft' }).expect(200);
    await assertNoEmail(post, 'draft');
  });
});

const assert = require('node:assert/strict');
const sinon = require('sinon');
const logging = require('@tryghost/logging');
const service = require('../../../../../core/server/services/rsvp');
const controllers = require('../../../../../core/frontend/apps/rsvp/controllers');
const constants = require('../../../../../core/frontend/apps/rsvp/constants');
const models = require('../../../../../core/server/models');

describe('RSVP Controllers', function () {
  let req;
  let res;
  let feedbackAddStub;

  beforeEach(function () {
    req = {
      post: {
        id: 'post-1',
        get: sinon.stub().callsFake((key) => {
          return { title: 'My Event', slug: 'my-event' }[key];
        }),
      },
      member: {
        id: 'member-1',
        email: 'member@example.com',
      },
      body: {},
    };

    res = {
      status: sinon.stub().callsFake(() => res),
      json: sinon.stub(),
    };

    sinon
      .stub(service, 'getSettings')
      .resolves({ capacity: -1, maxParty: 1, label: 'rsvp:my-event' });
    sinon.stub(service, 'getRegistration').resolves(undefined);
    sinon.stub(service, 'getAttendeeCount').resolves(0);
    sinon.stub(service, 'register').resolves({ created: true, party: 1 });
    sinon.stub(service, 'removeRegistration').resolves({ removed: true });

    feedbackAddStub = sinon.stub(models.MemberFeedback, 'add').resolves({});
  });

  afterEach(function () {
    sinon.restore();
  });

  describe('getRsvp', function () {
    it('returns event info and registration state for an unregistered member', async function () {
      await controllers.getRsvp(req, res);

      sinon.assert.calledOnce(res.json);
      const body = res.json.firstCall.args[0];
      assert.deepEqual(body, {
        event: {
          id: 'post-1',
          title: 'My Event',
          slug: 'my-event',
          capacity: { isLimited: false, isFull: false, remaining: null },
          maxParty: 1,
        },
        member: { email: 'member@example.com' },
        rsvp: { registered: false, party: null },
      });
    });

    it('returns the registration party when the member is registered', async function () {
      service.getRegistration.resolves({ id: 'rsvp-1', party: 3 });

      await controllers.getRsvp(req, res);

      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: true, party: 3 });
    });

    it('reports full capacity when the seats are taken', async function () {
      service.getSettings.resolves({ capacity: 2, maxParty: 1, label: 'rsvp:my-event' });
      service.getAttendeeCount.resolves(2);

      await controllers.getRsvp(req, res);

      assert.deepEqual(res.json.firstCall.args[0].event.capacity, {
        isLimited: true,
        isFull: true,
        remaining: 0,
      });
    });

    it('reports the remaining seats for limited events under capacity', async function () {
      service.getSettings.resolves({ capacity: 5, maxParty: 1, label: 'rsvp:my-event' });
      service.getAttendeeCount.resolves(2);

      await controllers.getRsvp(req, res);

      assert.deepEqual(res.json.firstCall.args[0].event.capacity, {
        isLimited: true,
        isFull: false,
        remaining: 3,
      });
    });

    it('counts a multi-seat party against the remaining seats', async function () {
      service.getSettings.resolves({ capacity: 10, maxParty: 4, label: 'rsvp:my-event' });
      service.getAttendeeCount.resolves(7);

      await controllers.getRsvp(req, res);

      assert.deepEqual(res.json.firstCall.args[0].event.capacity, {
        isLimited: true,
        isFull: false,
        remaining: 3,
      });
      assert.equal(res.json.firstCall.args[0].event.maxParty, 4);
    });

    it('responds with 500 when the service fails', async function () {
      sinon.stub(logging, 'error');
      service.getRegistration.rejects(new Error('db boom'));

      await controllers.getRsvp(req, res);

      sinon.assert.calledOnceWithExactly(res.status, 500);
      assert.equal(res.json.firstCall.args[0].error, 'Server error');
    });
  });

  describe('addRsvp', function () {
    it('registers with party 1 by default and records feedback', async function () {
      await controllers.addRsvp(req, res);

      sinon.assert.calledOnceWithExactly(
        service.register,
        req.post,
        'member-1',
        { capacity: -1, maxParty: 1, label: 'rsvp:my-event' },
        1,
      );
      sinon.assert.calledOnce(feedbackAddStub);
      sinon.assert.match(feedbackAddStub.firstCall.args[0], {
        member_id: 'member-1',
        post_id: 'post-1',
        score: constants.FEEDBACK_SCORE.RSVP_ADDED,
      });
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: true, party: 1 });
    });

    it('passes the requested party through to the service', async function () {
      service.getSettings.resolves({ capacity: -1, maxParty: 5, label: 'rsvp:my-event' });
      service.register.resolves({ created: true, party: 3 });
      req.body = { party: 3 };

      await controllers.addRsvp(req, res);

      assert.equal(service.register.firstCall.args[3], 3);
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: true, party: 3 });
    });

    it('rejects sizes above maxParty with 400', async function () {
      service.getSettings.resolves({ capacity: -1, maxParty: 2, label: 'rsvp:my-event' });
      req.body = { party: 3 };

      await controllers.addRsvp(req, res);

      sinon.assert.calledOnceWithExactly(res.status, 400);
      assert.equal(res.json.firstCall.args[0].error, 'Invalid party');
      sinon.assert.notCalled(service.register);
    });

    it('rejects non-positive and non-integer sizes with 400', async function () {
      for (const party of [0, -1, 1.5, '2', null]) {
        req.body = { party };
        await controllers.addRsvp(req, res);
      }

      sinon.assert.callCount(res.status, 5);
      sinon.assert.alwaysCalledWithExactly(res.status, 400);
      sinon.assert.notCalled(service.register);
    });

    it('rejects with 400 and the remaining seats when the party does not fit', async function () {
      service.register.resolves({ full: true, remaining: 2 });

      await controllers.addRsvp(req, res);

      sinon.assert.calledOnceWithExactly(res.status, 400);
      const body = res.json.firstCall.args[0];
      assert.equal(body.error, 'Capacity reached');
      assert.equal(body.remaining, 2);
      sinon.assert.notCalled(feedbackAddStub);
    });

    it('records no feedback when an existing registration is resized', async function () {
      service.register.resolves({ created: false, party: 2 });

      await controllers.addRsvp(req, res);

      sinon.assert.notCalled(feedbackAddStub);
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: true, party: 2 });
    });

    it('still succeeds when feedback recording fails', async function () {
      sinon.stub(logging, 'warn');
      feedbackAddStub.rejects(new Error('feedback boom'));

      await controllers.addRsvp(req, res);

      sinon.assert.neverCalledWith(res.status, 500);
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: true, party: 1 });
    });

    it('responds with 500 when registering fails', async function () {
      sinon.stub(logging, 'error');
      service.register.rejects(new Error('db boom'));

      await controllers.addRsvp(req, res);

      sinon.assert.calledOnceWithExactly(res.status, 500);
      assert.equal(res.json.firstCall.args[0].error, 'Server error');
    });
  });

  describe('removeRsvp', function () {
    it('removes the registration and records feedback', async function () {
      await controllers.removeRsvp(req, res);

      sinon.assert.calledOnceWithExactly(
        service.removeRegistration,
        req.post,
        'member-1',
        { capacity: -1, maxParty: 1, label: 'rsvp:my-event' },
      );
      sinon.assert.calledOnce(feedbackAddStub);
      sinon.assert.match(feedbackAddStub.firstCall.args[0], {
        member_id: 'member-1',
        post_id: 'post-1',
        score: constants.FEEDBACK_SCORE.RSVP_REMOVED,
      });
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: false, party: null });
    });

    it('is idempotent when the member has no registration', async function () {
      service.removeRegistration.resolves({ removed: false });

      await controllers.removeRsvp(req, res);

      sinon.assert.notCalled(feedbackAddStub);
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: false, party: null });
    });

    it('still succeeds when feedback recording fails', async function () {
      sinon.stub(logging, 'warn');
      feedbackAddStub.rejects(new Error('feedback boom'));

      await controllers.removeRsvp(req, res);

      sinon.assert.neverCalledWith(res.status, 500);
      assert.deepEqual(res.json.firstCall.args[0].rsvp, { registered: false, party: null });
    });

    it('responds with 500 when removal fails', async function () {
      sinon.stub(logging, 'error');
      service.removeRegistration.rejects(new Error('db boom'));

      await controllers.removeRsvp(req, res);

      sinon.assert.calledOnceWithExactly(res.status, 500);
      assert.equal(res.json.firstCall.args[0].error, 'Server error');
    });
  });
});

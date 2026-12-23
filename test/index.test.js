import { test, describe } from "node:test";
import assert from "node:assert/strict";
import createPlugin from "../src/index.js";
import { watchZoneFromConfig } from "../shared/watch-zones/index.js";
import { Watchdog } from "../src/watchdog.js";
import { ValidationError, StateError } from "../src/errors.js";
import { createMockApp } from "./mockApp.js";
import { ANCHOR, vesselAt } from "./helpers.js";

function setup() {
  const h = createMockApp();
  const plugin = createPlugin(h.app);
  return { h, plugin };
}

// A persisted circle zone with an anchor position at ANCHOR.
function droppedZone(extra = {}) {
  return JSON.stringify({
    type: "circle",
    radius: 60,
    position: { latitude: ANCHOR.latitude, longitude: ANCHOR.longitude },
    ...extra,
  });
}

// A plugin already in the "anchored + watching" configuration.
function watching(extra = {}) {
  const { h, plugin } = setup();
  plugin.configuration = {
    state: "emergency",
    anchorAlarmInterval: 60,
    enableEngineCheck: false,
    zone: droppedZone(),
    ...extra,
  };
  plugin.alarm_state = "normal";
  return { h, plugin };
}

describe("updateAnchorAlarm()", () => {
  test("emits a notification with the given state, method and message", () => {
    const { h, plugin } = setup();
    plugin.updateAnchorAlarm("alarm", "Custom", ["visual"]);
    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "alarm",
      method: ["visual"],
      message: "Custom",
    });
  });

  test("defaults the message from the state and uses visual+sound", () => {
    const { h, plugin } = setup();
    plugin.updateAnchorAlarm("warn");
    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "warn",
      method: ["visual", "sound"],
      message: "Warn",
    });
  });

  test("emits normal-state notifications when enableNormalNotifications is on", () => {
    const { h, plugin } = setup();
    plugin.configuration = { enableNormalNotifications: true };
    plugin.updateAnchorAlarm("normal", "Watching", ["visual"]);
    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "normal",
      method: ["visual"],
      message: "Watching",
    });
  });

  test("clears the notification for a normal state when normal notifications are disabled", () => {
    const { h, plugin } = setup();
    plugin.configuration = { enableNormalNotifications: false };
    plugin.updateAnchorAlarm("normal", "Watching", ["visual"]);
    assert.equal(h.lastDelta("notifications.navigation.anchor"), null);
  });

  test("still emits alarm-state notifications when normal notifications are disabled", () => {
    const { h, plugin } = setup();
    plugin.configuration = { enableNormalNotifications: false };
    plugin.updateAnchorAlarm("emergency", "Dragging", ["visual", "sound"]);
    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "emergency",
      method: ["visual", "sound"],
      message: "Dragging",
    });
  });
});

describe("updateAnchorState()", () => {
  test("a circle zone emits position, watchZone, maxRadius and zones meta", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    const zone = watchZoneFromConfig({ type: "circle", radius: 60 });
    plugin.updateAnchorState({ isSet: true, anchorPosition: ANCHOR, zone });

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.deepEqual(h.lastDelta("navigation.anchor.position"), {
      latitude: 37.8,
      longitude: -122.4,
    });
    assert.deepEqual(h.lastDelta("navigation.anchor.watchZone"), {
      type: "circle",
      radius: 60,
    });
    assert.equal(h.lastDelta("navigation.anchor.maxRadius"), 60);
    assert.deepEqual(h.lastDelta("navigation.anchor.meta").zones, [
      { state: "normal", lower: 0, upper: 60 },
      { state: "emergency", lower: 60 },
    ]);
  });

  test("a non-circle zone clears maxRadius", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    const fakeZone = {
      getConfig: () => ({ type: "weird" }),
      getCircleRadius: () => null,
    };
    plugin.updateAnchorState({ isSet: true, zone: fakeZone });
    assert.equal(h.lastDelta("navigation.anchor.maxRadius"), null);
  });

  test("clearing the anchor nulls every anchor path", () => {
    const { h, plugin } = setup();
    plugin.updateAnchorState({ isSet: false });
    assert.equal(h.lastDelta("navigation.anchor.state"), "off");
    assert.equal(h.lastDelta("navigation.anchor.position"), null);
    assert.equal(h.lastDelta("navigation.anchor.maxRadius"), null);
    assert.equal(h.lastDelta("navigation.anchor.watchZone"), null);
    assert.equal(h.lastDelta("navigation.anchor.currentRadius"), null);
    assert.equal(h.lastDelta("navigation.anchor.distanceFromBow"), null);
    assert.equal(h.lastDelta("navigation.anchor.bearingTrue"), null);
    assert.equal(h.lastDelta("navigation.anchor.apparentBearing"), null);
  });

  test("currentRadius is emitted as a parsed number", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    plugin.updateAnchorState({ isSet: true, currentRadius: "42.5" });
    assert.equal(h.lastDelta("navigation.anchor.currentRadius"), 42.5);
  });

  test("emits bow-referenced distance and bearings when provided", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    plugin.updateAnchorState({
      isSet: true,
      distanceFromBow: 33.3,
      bearingTrue: 1.5,
      apparentBearing: 0.75,
    });
    assert.equal(h.lastDelta("navigation.anchor.distanceFromBow"), 33.3);
    assert.equal(h.lastDelta("navigation.anchor.bearingTrue"), 1.5);
    assert.equal(h.lastDelta("navigation.anchor.apparentBearing"), 0.75);
  });

  test("emits a null apparentBearing to clear it, but leaves omitted paths untouched", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    plugin.updateAnchorState({ isSet: true, apparentBearing: null });
    assert.equal(h.lastDelta("navigation.anchor.apparentBearing"), null);
    // bearingTrue/distanceFromBow weren't in params, so they aren't emitted.
    assert.equal(h.hasDelta("navigation.anchor.bearingTrue"), false);
    assert.equal(h.hasDelta("navigation.anchor.distanceFromBow"), false);
  });
});

describe("resolveZone()", () => {
  test("builds a zone from a config object", () => {
    const { plugin } = setup();
    assert.equal(plugin.resolveZone({ type: "circle", radius: 50 }).getCircleRadius(), 50);
  });

  test("rejects a non-object zone", () => {
    const { plugin } = setup();
    assert.throws(() => plugin.resolveZone("nope"), ValidationError);
  });

  test("wraps an unknown zone type as a ValidationError", () => {
    const { plugin } = setup();
    assert.throws(() => plugin.resolveZone({ type: "triangle" }), ValidationError);
  });

  test("falls back to the saved zone when none is passed", () => {
    const { plugin } = setup();
    plugin.configuration = { zone: droppedZone() };
    assert.equal(plugin.resolveZone(null).getCircleRadius(), 60);
  });

  test("falls back to the default circle when nothing is passed or saved", () => {
    const { plugin } = setup();
    plugin.configuration = {};
    // No zone given and none configured now yields the default circle
    // (so dropAnchor with no zone still works) rather than throwing.
    const zone = plugin.resolveZone(null);
    assert.equal(zone.getConfig().type, "circle");
  });
});

describe("dropAnchor()", () => {
  test("drops at the current fix when no position is given", () => {
    const { h, plugin } = setup();
    plugin.configuration = {};
    h.setSelfPath("navigation.position.value", ANCHOR);

    plugin.dropAnchor({ zone: { type: "circle", radius: 60 } });

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.deepEqual(h.lastDelta("navigation.anchor.position"), ANCHOR);
  });

  test("drops here with a default zone when called with no args", () => {
    const { h, plugin } = setup();
    plugin.configuration = {};
    h.setSelfPath("navigation.position.value", ANCHOR);

    plugin.dropAnchor();

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.deepEqual(h.lastDelta("navigation.anchor.position"), ANCHOR);
  });

  test("rejects a drop with no position and no GPS fix", () => {
    const { plugin } = setup();
    plugin.configuration = {};
    // no navigation.position staged
    assert.throws(() => plugin.dropAnchor(), StateError);
  });

  test("rejects a non-numeric position", () => {
    const { plugin } = setup();
    plugin.configuration = {};
    assert.throws(
      () => plugin.dropAnchor({
        position: { latitude: "abc", longitude: 1 },
        zone: { type: "circle", radius: 60 },
      }),
      ValidationError,
    );
  });

  test("refuses to drop when the boat is already outside the zone", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 200, 0));
    assert.throws(
      () => plugin.dropAnchor({ position: ANCHOR, zone: { type: "circle", radius: 60 } }),
      StateError,
    );
  });

  test("allows a drop outside the zone when allowZoneOutsideVessel is set", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency", allowZoneOutsideVessel: true };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 200, 0));
    plugin.dropAnchor({ position: ANCHOR, zone: { type: "circle", radius: 60 } });

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.equal(h.calls.subscriptions.length, 1);
  });

  test("success emits anchor deltas, saves zone+position, and starts watching", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    plugin.dropAnchor({ position: ANCHOR, zone: { type: "circle", radius: 60 } });

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.deepEqual(h.lastDelta("navigation.anchor.position"), {
      latitude: 37.8,
      longitude: -122.4,
    });
    const saved = JSON.parse(plugin.configuration.zone);
    assert.equal(saved.type, "circle");
    assert.equal(saved.radius, 60);
    assert.deepEqual(saved.position, { latitude: 37.8, longitude: -122.4 });
    assert.ok(h.calls.savePluginOptions.length >= 1);
    assert.equal(h.calls.subscriptions.length, 1);
  });
});

describe("setZone()", () => {
  test("rejects a null zone", () => {
    const { plugin } = setup();
    plugin.configuration = { zone: droppedZone() };
    assert.throws(() => plugin.setZone(null), ValidationError);
  });

  test("fails when no anchor is dropped", () => {
    const { plugin } = setup();
    plugin.configuration = {};
    assert.throws(() => plugin.setZone({ type: "circle", radius: 80 }), StateError);
  });

  test("fails when there is no GPS fix", () => {
    const { plugin } = setup();
    plugin.configuration = { zone: droppedZone() };
    assert.throws(() => plugin.setZone({ type: "circle", radius: 80 }), StateError);
  });

  test("refuses a zone that no longer contains the boat", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 50, 0));
    assert.throws(() => plugin.setZone({ type: "circle", radius: 40 }), StateError);
  });

  test("allows a zone that excludes the boat when allowZoneOutsideVessel is set", () => {
    const { h, plugin } = setup();
    plugin.configuration = {
      zone: droppedZone(),
      state: "emergency",
      allowZoneOutsideVessel: true,
    };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 50, 0));
    plugin.setZone({ type: "circle", radius: 40 });

    assert.equal(JSON.parse(plugin.configuration.zone).radius, 40);
    assert.ok(h.calls.savePluginOptions.length >= 1);
  });

  test("lets the zone grow in steps while the boat is already outside", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 100, 0));

    for (const radius of [70, 80, 90, 100, 110]) {
      plugin.setZone({ type: "circle", radius });
      assert.equal(JSON.parse(plugin.configuration.zone).radius, radius);
    }
  });

  test("judges a sector zone by its arc, not its radius alone", () => {
    const { h, plugin } = setup();
    // The boat lies 40 m south, inside the radius but outside the arc.
    plugin.configuration = {
      zone: droppedZone({ type: "sector", radius: 60, startAngle: 270, endAngle: 90 }),
      state: "emergency",
    };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 40, 180));
    plugin.setZone({ type: "circle", radius: 30 });

    assert.equal(JSON.parse(plugin.configuration.zone).radius, 30);
  });

  test("replaces a saved zone that can't be built, still guarding the new one", () => {
    const { h, plugin } = setup();
    plugin.configuration = {
      zone: droppedZone({ type: "Circle" }),
      state: "emergency",
    };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    assert.throws(() => plugin.setZone({ type: "circle", radius: 5 }), StateError);

    plugin.setZone({ type: "circle", radius: 60 });
    assert.equal(JSON.parse(plugin.configuration.zone).type, "circle");
  });

  test("lets the anchor move while the boat is already outside", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 100, 0));
    const moved = vesselAt(ANCHOR, 20, 0);
    plugin.setZone({ type: "circle", radius: 60 }, moved);

    assert.deepEqual(JSON.parse(plugin.configuration.zone).position, moved);
  });

  test("success updates the saved zone and persists", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 40, 0));
    plugin.setZone({ type: "circle", radius: 120 });

    const saved = JSON.parse(plugin.configuration.zone);
    assert.equal(saved.radius, 120);
    assert.deepEqual(saved.position, { latitude: 37.8, longitude: -122.4 });
    assert.ok(h.calls.savePluginOptions.length >= 1);
  });

  test("a given position moves the anchor and emits the position delta", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    const moved = vesselAt(ANCHOR, 30, 90);
    plugin.setZone({ type: "circle", radius: 60 }, moved);

    assert.deepEqual(h.lastDelta("navigation.anchor.position"), moved);
    assert.deepEqual(JSON.parse(plugin.configuration.zone).position, moved);
  });

  test("a move updates the open session instead of starting a new one", () => {
    const { h, plugin } = setup();
    plugin.configuration = { state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    plugin.dropAnchor({ position: ANCHOR, zone: { type: "circle", radius: 60 } });
    const moved = vesselAt(ANCHOR, 20, 90);
    plugin.setZone({ type: "circle", radius: 60 }, moved);

    const sessions = plugin.sessionLog.all();
    assert.equal(sessions.length, 1);
    assert.deepEqual(sessions[0].position, moved);
    assert.equal(sessions[0].raisedAt, undefined);
  });

  test("rejects a non-numeric move position", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    assert.throws(
      () => plugin.setZone({ type: "circle", radius: 60 }, { latitude: "abc", longitude: 1 }),
      ValidationError,
    );
  });

  test("rejects a move position missing a coordinate", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    assert.throws(
      () => plugin.setZone({ type: "circle", radius: 60 }, { latitude: 12.5 }),
      ValidationError,
    );
  });

  test("refuses a move that leaves the boat outside the zone", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 10, 0));
    assert.throws(
      () => plugin.setZone({ type: "circle", radius: 60 }, vesselAt(ANCHOR, 200, 90)),
      StateError,
    );
  });
});

describe("setRadius() (legacy shim)", () => {
  test("rejects null and non-numeric radius", () => {
    const { plugin } = setup();
    plugin.configuration = {};
    assert.throws(() => plugin.setRadius(null), ValidationError);
    assert.throws(() => plugin.setRadius("abc"), ValidationError);
  });

  test("routes a numeric radius through setZone", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), state: "emergency" };
    h.setSelfPath("navigation.position.value", vesselAt(ANCHOR, 30, 0));
    plugin.setRadius(150);
    assert.equal(JSON.parse(plugin.configuration.zone).radius, 150);
  });
});

describe("raiseAnchor()", () => {
  test("clears the saved zone, persists, and stops watching", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone() };
    plugin.raiseAnchor();
    assert.equal(plugin.configuration.zone, undefined);
    assert.ok(h.calls.savePluginOptions.length >= 1);
    assert.equal(h.lastDelta("navigation.anchor.state"), "off");
    assert.equal(h.lastStatus(), "Off");
  });

  test("clears the notification so the next anchor watch starts a fresh lifecycle", () => {
    const { h, plugin } = setup();
    plugin.configuration = { zone: droppedZone(), enableNormalNotifications: true };
    plugin.raiseAnchor();
    assert.equal(h.lastDelta("notifications.navigation.anchor"), null);

    plugin.startWatchingPosition();
    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "normal",
      method: ["visual"],
      message: "Watching",
    });
  });
});

describe("checkPosition()", () => {
  test("inside the zone keeps the state normal and reports currentRadius", () => {
    const { h, plugin } = watching();
    plugin.checkPosition(vesselAt(ANCHOR, 40, 0));
    assert.equal(plugin.alarm_state, "normal");
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.currentRadius") - 40) < 1);
    assert.equal(h.hasDelta("notifications.navigation.anchor"), false);
  });

  test("outside the zone raises the configured alarm state", () => {
    const { h, plugin } = watching();
    plugin.checkPosition(vesselAt(ANCHOR, 120, 0));
    assert.equal(plugin.alarm_state, "emergency");
    const note = h.lastDelta("notifications.navigation.anchor");
    assert.equal(note.state, "emergency");
    assert.match(note.message, /Dragging/);
    assert.ok(plugin.lastAlarmSent > 0);
    assert.ok(h.calls.pluginError.includes("Dragging"));
  });

  test("engine override disables the alarm and raises the anchor", () => {
    const { h, plugin } = watching({ enableEngineCheck: true });
    h.setSelfPath("propulsion", {
      port: { revolutions: { value: 900, timestamp: new Date().toISOString() } },
    });
    plugin.checkPosition(vesselAt(ANCHOR, 120, 0));

    assert.equal(plugin.alarm_state, "normal");
    const note = h.lastDelta("notifications.navigation.anchor");
    assert.equal(note.state, "normal");
    assert.match(note.message, /Engines on/);
    assert.equal(plugin.configuration.zone, undefined); // raiseAnchor cleared it
  });

  test("does not re-alarm within the throttle interval", () => {
    const { h, plugin } = watching();
    plugin.alarm_state = "emergency";
    plugin.lastAlarmSent = Date.now();
    h.reset();
    plugin.checkPosition(vesselAt(ANCHOR, 120, 0));
    assert.equal(h.hasDelta("notifications.navigation.anchor"), false);
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), true);
  });

  test("reports bow-referenced distance and bearings using the heading", () => {
    const { h, plugin } = watching();
    h.setSelfPath("navigation.headingTrue.value", 0); // pointing due north
    // Vessel 40 m due south of the anchor → anchor bears due north, dead ahead.
    plugin.checkPosition(vesselAt(ANCHOR, 40, 180));
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.distanceFromBow") - 40) < 1);
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.bearingTrue")) < 0.01); // ~0 rad
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.apparentBearing")) < 0.01); // dead ahead
  });

  test("applies the GPS→bow offset along the heading", () => {
    const { h, plugin } = watching();
    h.setSelfPath("navigation.headingTrue.value", 0); // north
    h.setSelfPath("sensors.gps.fromBow.value", 10); // antenna 10 m aft of the bow
    // Vessel 40 m due south → bow sits 10 m north of the antenna → 30 m out.
    plugin.checkPosition(vesselAt(ANCHOR, 40, 180));
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.distanceFromBow") - 30) < 1);
  });

  test("nulls apparentBearing when heading is unknown but still reports the rest", () => {
    const { h, plugin } = watching();
    plugin.checkPosition(vesselAt(ANCHOR, 40, 180));
    assert.equal(h.lastDelta("navigation.anchor.apparentBearing"), null);
    assert.ok(Math.abs(h.lastDelta("navigation.anchor.distanceFromBow") - 40) < 1);
    assert.equal(h.hasDelta("navigation.anchor.bearingTrue"), true);
  });
});

describe("rebroadcastAnchorState()", () => {
  test("re-emits the static anchor paths from the saved zone", () => {
    const { h, plugin } = watching();
    h.reset();
    plugin.rebroadcastAnchorState();

    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.deepEqual(h.lastDelta("navigation.anchor.position"), {
      latitude: ANCHOR.latitude,
      longitude: ANCHOR.longitude,
    });
    assert.deepEqual(h.lastDelta("navigation.anchor.watchZone"), {
      type: "circle",
      radius: 60,
    });
    assert.equal(h.lastDelta("navigation.anchor.maxRadius"), 60);
  });

  test("does not re-emit the per-fix dynamic paths", () => {
    const { h, plugin } = watching();
    h.reset();
    plugin.rebroadcastAnchorState();
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), false);
    assert.equal(h.hasDelta("navigation.anchor.distanceFromBow"), false);
    assert.equal(h.hasDelta("navigation.anchor.bearingTrue"), false);
    assert.equal(h.hasDelta("navigation.anchor.apparentBearing"), false);
  });

  test("emits nothing when no anchor is dropped", () => {
    const { h, plugin } = setup();
    plugin.configuration = {};
    plugin.rebroadcastAnchorState();
    assert.equal(h.hasDelta("navigation.anchor.position"), false);
    assert.equal(h.hasDelta("navigation.anchor.state"), false);
  });

  test("startWatchingPosition schedules the timer and stop clears it", () => {
    const { plugin } = watching();
    plugin.startWatchingPosition();
    assert.ok(plugin.rebroadcastTimer);
    plugin.stopWatchingPosition();
    assert.equal(plugin.rebroadcastTimer, null);
  });
});

describe("handlePositionUpdate()", () => {
  test("a position update triggers a position check", () => {
    const { h, plugin } = watching();
    plugin.handlePositionUpdate({
      updates: [{ values: [{ path: "navigation.position", value: vesselAt(ANCHOR, 40, 0) }] }],
    });
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), true);
  });

  test("a delta without a position is ignored", () => {
    const { h, plugin } = watching();
    plugin.handlePositionUpdate({
      updates: [{ values: [{ path: "navigation.speedOverGround", value: 3 }] }],
    });
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), false);
  });

  test("resets the position watchdog when a fix arrives", () => {
    const { plugin } = watching();
    let resets = 0;
    plugin.positionWatchdogTimer = { reset: () => resets++ };
    plugin.handlePositionUpdate({
      updates: [{ values: [{ path: "navigation.position", value: vesselAt(ANCHOR, 40, 0) }] }],
    });
    assert.equal(resets, 1);
  });
});

describe("glitch filter", () => {
  const T0 = Date.parse("2026-01-01T00:00:00Z");

  function positionDelta(position, offsetSec) {
    return {
      updates: [
        {
          timestamp: new Date(T0 + offsetSec * 1000).toISOString(),
          values: [{ path: "navigation.position", value: position }],
        },
      ],
    };
  }

  test("a glitched fix never reaches checkPosition, so it cannot trigger the drag alarm", () => {
    const { h, plugin } = watching({ glitchFilterSpeed: 5 });
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    h.reset();

    // 500 m in one second — far outside the 60 m zone, but plainly a glitch.
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 0), 1));
    assert.equal(plugin.alarm_state, "warn");
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), false);
    assert.match(h.calls.pluginError[0], /glitch/i);
  });

  test("glitching raises a visual warn notification, once per run", () => {
    const { h, plugin } = watching({ glitchFilterSpeed: 5 });
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    h.reset();

    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 0), 1));
    const note = h.lastDelta("notifications.navigation.anchor");
    assert.equal(note.state, "warn");
    assert.match(note.message, /glitch/i);
    assert.deepEqual(note.method, ["visual"]);

    // Further glitches in the same run don't re-emit the notification.
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 90), 2));
    const notes = h
      .deltas()
      .filter((d) => d.path === "notifications.navigation.anchor");
    assert.equal(notes.length, 1);
  });

  test("the next good fix clears the glitch warn and resumes checking", () => {
    const { h, plugin } = watching({ glitchFilterSpeed: 5 });
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 0), 1));
    h.reset();

    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 42, 0), 2));
    assert.equal(plugin.alarm_state, "normal");
    assert.equal(h.lastDelta("notifications.navigation.anchor").state, "normal");
    assert.equal(h.calls.status[0], "Watching");
    assert.equal(h.hasDelta("navigation.anchor.currentRadius"), true);
    assert.equal(h.calls.pluginError.length, 0);
  });

  test("an active drag alarm is not downgraded by a glitch", () => {
    const { h, plugin } = watching({ glitchFilterSpeed: 5 });
    // First fix is always accepted: 120 m out trips the 60 m zone.
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 120, 0), 0));
    assert.equal(plugin.alarm_state, "emergency");

    // A glitch during the drag must leave the emergency notification alone.
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 800, 0), 1));
    assert.equal(plugin.alarm_state, "emergency");
    assert.equal(h.lastDelta("notifications.navigation.anchor").state, "emergency");
    assert.match(h.calls.pluginError[h.calls.pluginError.length - 1], /glitch/i);

    // Next good fix, still dragging, inside the alarm re-send interval: no new
    // notification, but the Dragging plugin error is put back.
    h.reset();
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 121, 0), 2));
    assert.equal(h.hasDelta("notifications.navigation.anchor"), false);
    assert.ok(h.calls.pluginError.includes("Dragging"));
  });

  test("a zone change is judged by the last good fix during a glitch", () => {
    const { h, plugin } = watching({ glitchFilterSpeed: 5 });
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    // 500 m in one second: rejected, and it is also what getSelfPath answers.
    const glitch = vesselAt(ANCHOR, 500, 0);
    plugin.handlePositionUpdate(positionDelta(glitch, 1));
    h.setSelfPath("navigation.position.value", glitch);
    assert.equal(plugin.positionGlitched, true);

    // The boat is still 40 m out: a shrink past it is refused, a grow accepted.
    assert.throws(() => plugin.setZone({ type: "circle", radius: 30 }), StateError);
    plugin.setZone({ type: "circle", radius: 70 });
    assert.equal(JSON.parse(plugin.configuration.zone).radius, 70);
  });

  test("glitched fixes still reset the position watchdog", () => {
    const { plugin } = watching({ glitchFilterSpeed: 5 });
    let resets = 0;
    plugin.positionWatchdogTimer = { reset: () => resets++ };
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 0), 1));
    assert.equal(resets, 2);
  });

  test("with the filter off (the default) a fast jump alarms as before", () => {
    const { h, plugin } = watching();
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 500, 0), 1));
    assert.equal(plugin.alarm_state, "emergency");
    assert.equal(h.lastDelta("notifications.navigation.anchor").state, "emergency");
  });

  test("startWatchingPosition resets the filter state", () => {
    const { plugin } = watching({ glitchFilterSpeed: 5 });
    plugin.handlePositionUpdate(positionDelta(vesselAt(ANCHOR, 40, 0), 0));
    assert.ok(plugin.glitchFilter.lastGood);
    plugin.startWatchingPosition();
    assert.equal(plugin.glitchFilter.lastGood, null);
    assert.equal(plugin.positionGlitched, false);
  });
});

describe("start()", () => {
  test("migrates a legacy radius config and persists the upgrade", () => {
    const { h, plugin } = setup();
    const ret = plugin.start({ radius: 50, noPositionAlarmTime: 0 });

    assert.equal(ret, undefined);
    assert.deepEqual(JSON.parse(plugin.configuration.zone), { type: "circle", radius: 50 });
    assert.equal(plugin.configuration.radius, undefined);
    assert.equal(h.calls.savePluginOptions.length, 1);
    assert.ok(h.metas().length > 0);
    assert.equal(h.calls.subscriptions.length, 0); // no saved position → not watching
    assert.equal(h.calls.actionHandlers.length, 2);
  });

  test("resumes watching when a dropped anchor is already saved", () => {
    const { h, plugin } = setup();
    const ret = plugin.start({ zone: droppedZone(), noPositionAlarmTime: 0, state: "emergency" });

    assert.equal(ret, undefined);
    assert.equal(h.lastDelta("navigation.anchor.state"), "on");
    assert.equal(h.calls.subscriptions.length, 1);
    assert.equal(h.calls.savePluginOptions.length, 0); // nothing to migrate
  });

  test("creates a position watchdog when noPositionAlarmTime > 0", () => {
    const { plugin } = setup();
    plugin.start({ noPositionAlarmTime: 60 });
    assert.ok(plugin.positionWatchdogTimer instanceof Watchdog);
  });

  test("clears the Started notification when normal notifications are disabled", () => {
    const { h, plugin } = setup();
    plugin.start({ noPositionAlarmTime: 0, enableNormalNotifications: false });
    assert.equal(h.lastDelta("notifications.navigation.anchor"), null);
  });

  test("refuses to start on a server older than the minimum", () => {
    const h = createMockApp({ config: { version: "2.30.0" } });
    const plugin = createPlugin(h.app);
    plugin.start({ zone: droppedZone(), noPositionAlarmTime: 0, state: "emergency" });

    assert.equal(plugin.started, false);
    assert.equal(h.calls.pluginError.length, 1);
    assert.match(h.calls.pluginError[0], /Requires signalk-server >=2\.31\.0-0, running 2\.30\.0/);
    assert.equal(h.calls.errors.length, 1);
    // Nothing else ran: no deltas, no subscription, no action handlers.
    assert.equal(h.deltas().length, 0);
    assert.equal(h.calls.subscriptions.length, 0);
    assert.equal(h.calls.actionHandlers.length, 0);
    assert.equal(h.calls.status.length, 0);

    // ...and the stop() that follows leaves the error status in place.
    plugin.stop();
    assert.equal(h.deltas().length, 0);
    assert.equal(h.calls.status.length, 0);
  });

  test("refuses to start when the server version is unreadable", () => {
    const h = createMockApp({ config: {} });
    const plugin = createPlugin(h.app);
    plugin.start({ noPositionAlarmTime: 0 });

    assert.equal(plugin.started, false);
    assert.equal(h.calls.pluginError.length, 1);
    assert.equal(h.calls.status.length, 0);
  });

  test("starts on a supported server, including its prereleases", () => {
    for (const version of ["2.31.0", "2.42.1", "2.31.0-beta.2", "2.32.0-beta.1"]) {
      const h = createMockApp({ config: { version } });
      const plugin = createPlugin(h.app);
      plugin.start({ noPositionAlarmTime: 0 });

      assert.equal(plugin.started, true, version);
      assert.equal(h.calls.pluginError.length, 0, version);
      assert.equal(h.calls.status[0], "Started", version);
    }
  });
});

describe("stop()", () => {
  test("resets the alarm, clears anchor state, and stops watching", () => {
    const { h, plugin } = setup();
    plugin.start({ zone: droppedZone(), noPositionAlarmTime: 0, state: "emergency" });
    plugin.alarm_state = "emergency";
    h.reset();
    plugin.stop();

    assert.equal(plugin.alarm_state, "normal");
    assert.equal(h.lastDelta("navigation.anchor.state"), "off");
    assert.equal(h.lastStatus(), "Stopped");
  });

  test("clears a stale notification even when nothing was alarming", () => {
    const { h, plugin } = setup();
    plugin.start({ zone: droppedZone(), noPositionAlarmTime: 0, state: "emergency" });
    h.reset();
    plugin.stop();

    assert.deepEqual(h.lastDelta("notifications.navigation.anchor"), {
      state: "normal",
      method: ["visual"],
      message: "Stopped",
    });
  });

  test("releases the watch and discards the watchdog", () => {
    const { plugin } = setup();
    plugin.start({ zone: droppedZone(), noPositionAlarmTime: 60, state: "emergency" });
    assert.equal(plugin.onStop.length, 1);
    assert.ok(plugin.rebroadcastTimer);
    assert.ok(plugin.positionWatchdogTimer.timer);

    plugin.stop();
    assert.equal(plugin.onStop.length, 0);
    assert.equal(plugin.rebroadcastTimer, null);
    // Dropped entirely, so a restart with the watchdog disabled can't re-arm it.
    assert.equal(plugin.positionWatchdogTimer, false);
  });

  test("tears down a start that threw partway through", () => {
    const { h, plugin } = setup();
    // reconcile() runs right after the watch is wired up, so a throw here
    // leaves a live subscription, rebroadcast interval and watchdog behind.
    plugin.sessionLog = {
      reconcile: () => {
        throw new Error("boom");
      },
    };
    const err = plugin.start({ zone: droppedZone(), noPositionAlarmTime: 60, state: "emergency" });

    assert.ok(err instanceof Error);
    assert.equal(plugin.onStop.length, 1);
    assert.ok(plugin.positionWatchdogTimer.timer);

    h.reset();
    plugin.stop();

    assert.equal(plugin.onStop.length, 0);
    assert.equal(plugin.rebroadcastTimer, null);
    assert.equal(plugin.positionWatchdogTimer, false);
    // The partial start did reach the tree, so stop() still clears it.
    assert.equal(h.lastDelta("navigation.anchor.state"), "off");
    assert.equal(h.lastStatus(), "Stopped");
  });

  test("is idempotent — a second stop is a no-op", () => {
    const { h, plugin } = setup();
    plugin.start({ zone: droppedZone(), noPositionAlarmTime: 60, state: "emergency" });
    plugin.stop();
    h.reset();
    plugin.stop();

    assert.equal(h.deltas().length, 0);
    assert.equal(h.calls.status.length, 0);
  });
});

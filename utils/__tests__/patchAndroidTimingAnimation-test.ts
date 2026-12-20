import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Animated } from "react-native";

import { patchAndroidTimingAnimation } from "../patchAndroidTimingAnimation";

type TimingConfig = Animated.TimingAnimationConfig;

function createDummyAnimation(): Animated.CompositeAnimation {
  return {
    start: jest.fn(),
    stop: jest.fn(),
    reset: jest.fn(),
  };
}

describe("patchAndroidTimingAnimation", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("does not patch non-Android platforms", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };

    expect(patchAndroidTimingAnimation(animatedModule, "ios")).toBe(false);
    expect(patchAndroidTimingAnimation(animatedModule, "web")).toBe(false);
    expect(animatedModule.timing).toBe(originalTiming);
  });

  it("is idempotent on Android", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };

    expect(patchAndroidTimingAnimation(animatedModule, "android")).toBe(true);
    const wrapped = animatedModule.timing;
    expect(patchAndroidTimingAnimation(animatedModule, "android")).toBe(false);
    expect(animatedModule.timing).toBe(wrapped);
  });

  it("downgrades useNativeDriver to false on Android and preserves isInteraction semantics", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };
    patchAndroidTimingAnimation(animatedModule, "android");

    const value = new Animated.Value(0);
    const inputConfig: TimingConfig = {
      toValue: 1,
      duration: 200,
      useNativeDriver: true,
    };

    animatedModule.timing(value, inputConfig);

    expect(inputConfig.useNativeDriver).toBe(true);
    expect(originalTiming).toHaveBeenCalledWith(value, {
      toValue: 1,
      duration: 200,
      useNativeDriver: false,
      isInteraction: false,
    });
  });

  it("preserves explicit isInteraction when downgrading", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };
    patchAndroidTimingAnimation(animatedModule, "android");

    const value = new Animated.Value(0);
    animatedModule.timing(value, {
      toValue: 1,
      duration: 150,
      useNativeDriver: true,
      isInteraction: true,
    });

    expect(originalTiming).toHaveBeenCalledWith(value, {
      toValue: 1,
      duration: 150,
      useNativeDriver: false,
      isInteraction: true,
    });
  });

  it("passes through animations that already use the JS driver", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };
    patchAndroidTimingAnimation(animatedModule, "android");

    const value = new Animated.Value(0);
    const config: TimingConfig = { toValue: 1, duration: 100, useNativeDriver: false };
    animatedModule.timing(value, config);

    expect(originalTiming).toHaveBeenCalledWith(value, config);
  });

  it("drives already-native scalar Animated.Value via setValue without invoking FrameBasedAnimationDriver", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };
    patchAndroidTimingAnimation(animatedModule, "android");

    const frames: FrameRequestCallback[] = [];
    let now = 1000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const origRaf = global.requestAnimationFrame;
    const origCancelRaf = global.cancelAnimationFrame;
    global.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    }) as unknown as typeof requestAnimationFrame;
    global.cancelAnimationFrame = jest.fn() as unknown as typeof cancelAnimationFrame;

    try {
      const nativeValue = {
        _value: 0,
        __isNative: true,
        __getValue() {
          return this._value;
        },
        setValue: jest.fn(function (this: { _value: number }, next: number) {
          this._value = next;
        }),
      };

      const onEnd = jest.fn();
      const anim = animatedModule.timing(nativeValue as unknown as Animated.Value, {
        toValue: 1,
        duration: 100,
        easing: (t) => t,
        useNativeDriver: true,
      });

      expect(originalTiming).not.toHaveBeenCalled();

      anim.start(onEnd);
      expect(frames).toHaveLength(1);

      now = 1050;
      frames[0](now);
      expect(nativeValue.setValue).toHaveBeenLastCalledWith(0.5);
      expect(onEnd).not.toHaveBeenCalled();

      now = 1100;
      frames[1](now);
      expect(nativeValue.setValue).toHaveBeenLastCalledWith(1);
      expect(onEnd).toHaveBeenCalledWith({ finished: true });
    } finally {
      global.requestAnimationFrame = origRaf;
      global.cancelAnimationFrame = origCancelRaf;
    }
  });

  it("stops an already-native fallback animation cleanly", () => {
    const originalTiming = jest.fn(() => createDummyAnimation());
    const animatedModule = { timing: originalTiming as unknown as typeof Animated.timing };
    patchAndroidTimingAnimation(animatedModule, "android");

    const origRaf = global.requestAnimationFrame;
    const origCancelRaf = global.cancelAnimationFrame;
    global.requestAnimationFrame = jest.fn(() => 42) as unknown as typeof requestAnimationFrame;
    global.cancelAnimationFrame = jest.fn() as unknown as typeof cancelAnimationFrame;

    try {
      const nativeValue = {
        _value: 0,
        __isNative: true,
        __getValue: () => 0,
        setValue: jest.fn(),
      };

      const onEnd = jest.fn();
      const anim = animatedModule.timing(nativeValue as unknown as Animated.Value, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      });

      anim.start(onEnd);
      anim.stop();

      expect(global.cancelAnimationFrame).toHaveBeenCalledWith(42);
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(onEnd).toHaveBeenCalledWith({ finished: false });
    } finally {
      global.requestAnimationFrame = origRaf;
      global.cancelAnimationFrame = origCancelRaf;
    }
  });

  it("can patch the real react-native Animated.timing export cleanly", () => {
    const originalTiming = Animated.timing;
    const rnAnimated = require("react-native/Libraries/Animated/Animated");

    try {
      expect(Animated).toBe(rnAnimated);
      expect(patchAndroidTimingAnimation(Animated, "android")).toBe(true);
      expect(Animated.timing).not.toBe(originalTiming);
      expect(rnAnimated.timing).toBe(Animated.timing);
    } finally {
      (Animated as { timing: typeof Animated.timing }).timing = originalTiming;
    }
  });
});

import { Animated, Easing, Platform } from "react-native";

type AnyAnimatedValue = Animated.Value | Animated.ValueXY | Animated.AnimatedValue;
type TimingFn = typeof Animated.timing;

const PATCHED_FLAG = "__bogAndroidTimingPatched";

function hasNativeAnimatedNode(node: unknown, visited = new Set<unknown>()): boolean {
  if (!node || typeof node !== "object" || visited.has(node)) {
    return false;
  }
  visited.add(node);

  const candidate = node as {
    __isNative?: boolean;
    __getChildren?: () => unknown[];
    x?: unknown;
    y?: unknown;
    r?: unknown;
    g?: unknown;
    b?: unknown;
    a?: unknown;
  };

  if (candidate.__isNative) {
    return true;
  }

  for (const key of ["x", "y", "r", "g", "b", "a"] as const) {
    if (candidate[key] && hasNativeAnimatedNode(candidate[key], visited)) {
      return true;
    }
  }

  if (typeof candidate.__getChildren === "function") {
    for (const child of candidate.__getChildren()) {
      if (hasNativeAnimatedNode(child, visited)) {
        return true;
      }
    }
  }

  return false;
}

type ScalarAnimatedValue = {
  _value?: number;
  setValue: (value: number) => void;
  __getValue: () => number;
  resetAnimation?: () => void;
};

function isScalarAnimatedValue(value: unknown): value is ScalarAnimatedValue {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as ScalarAnimatedValue).setValue === "function" &&
    typeof (value as ScalarAnimatedValue).__getValue === "function"
  );
}

function createJsTimingForNativeValue(
  value: ScalarAnimatedValue,
  config: Animated.TimingAnimationConfig & {
    toValue: number;
    onComplete?: Animated.EndCallback;
  }
): Animated.CompositeAnimation {
  const duration = config.duration ?? 500;
  const delay = config.delay ?? 0;
  const easing = config.easing ?? Easing.inOut(Easing.ease);
  const toValue = config.toValue;

  let active = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let rafId: number | null = null;
  let currentEndCallback: Animated.EndCallback | undefined;

  const finish = (finished: boolean) => {
    const cb = currentEndCallback;
    currentEndCallback = undefined;
    cb?.({ finished });
  };

  const clearScheduled = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const animation: Animated.CompositeAnimation & {
    _isUsingNativeDriver: () => boolean;
    _startNativeLoop: () => void;
  } = {
    start(callback?: Animated.EndCallback) {
      clearScheduled();
      active = true;
      currentEndCallback =
        callback && config.onComplete
          ? (result) => {
              config.onComplete?.(result);
              callback(result);
            }
          : callback ?? config.onComplete;

      const begin = () => {
        timeoutId = null;
        if (!active) {
          return;
        }
        const fromValue = typeof value._value === "number" ? value._value : value.__getValue();
        if (duration <= 0) {
          active = false;
          value.setValue(toValue);
          finish(true);
          return;
        }

        const startTime = Date.now();
        const step = () => {
          rafId = null;
          if (!active) {
            return;
          }
          const elapsed = Date.now() - startTime;
          if (elapsed >= duration) {
            active = false;
            value.setValue(fromValue + easing(1) * (toValue - fromValue));
            finish(true);
            return;
          }
          const progress = Math.max(0, Math.min(1, elapsed / duration));
          value.setValue(fromValue + easing(progress) * (toValue - fromValue));
          if (active) {
            rafId = requestAnimationFrame(step);
          }
        };

        rafId = requestAnimationFrame(step);
      };

      if (delay > 0) {
        timeoutId = setTimeout(begin, delay);
      } else {
        begin();
      }
    },

    stop() {
      if (!active) {
        return;
      }
      active = false;
      clearScheduled();
      finish(false);
    },

    reset() {
      this.stop();
      value.resetAnimation?.();
    },

    _isUsingNativeDriver() {
      return false;
    },

    _startNativeLoop() {
      this.start();
    },
  };

  return animation;
}

/**
 * Work around React Native 0.70.5 Android FrameBasedAnimationDriver crash
 * ("Calculated frame index should never be lower than 0", react-native#35766)
 * on devices where Choreographer frame timestamps can move backwards (e.g. dynamic
 * refresh rate / VSync jitter). Only Animated.timing uses FrameBasedAnimationDriver;
 * downgrading it to the JS driver avoids instantiating it while keeping Animated.event,
 * Animated.spring, Animated.decay and Reanimated untouched.
 */
export function patchAndroidTimingAnimation(
  animatedModule: { timing: TimingFn } = Animated,
  platformOS: string = Platform.OS
): boolean {
  if (platformOS !== "android") {
    return false;
  }

  const originalTiming = animatedModule.timing as TimingFn & { [PATCHED_FLAG]?: boolean };
  if (typeof originalTiming !== "function" || originalTiming[PATCHED_FLAG]) {
    return false;
  }

  const patchedTiming = function (
    value: AnyAnimatedValue,
    config: Animated.TimingAnimationConfig
  ): Animated.CompositeAnimation {
    if (!config?.useNativeDriver) {
      return originalTiming(value, config);
    }

    if (hasNativeAnimatedNode(value) || hasNativeAnimatedNode(config.toValue)) {
      if (isScalarAnimatedValue(value) && typeof config.toValue === "number") {
        return createJsTimingForNativeValue(
          value,
          config as Animated.TimingAnimationConfig & {
            toValue: number;
            onComplete?: Animated.EndCallback;
          }
        );
      }
      return originalTiming(value, config);
    }

    return originalTiming(value, {
      ...config,
      useNativeDriver: false,
      isInteraction: config.isInteraction ?? false,
    });
  } as TimingFn & { [PATCHED_FLAG]?: boolean };

  patchedTiming[PATCHED_FLAG] = true;
  animatedModule.timing = patchedTiming;
  return true;
}

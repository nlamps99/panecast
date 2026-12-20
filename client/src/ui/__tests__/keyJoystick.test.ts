import { Keys, withModifiers } from '../../protocol/keys';
import { joystickAxisSteps, joystickEdgeDirection, JOYSTICK_STEP_X, keyForDirection } from '../KeyJoystick';

describe('KeyJoystick math', () => {
  it('emits discrete cursor steps proportional to drag distance in both directions', () => {
    const first = joystickAxisSteps(0, 6, JOYSTICK_STEP_X);
    expect(first).toEqual({ nextSlot: 0, count: 0, sign: 0 });

    const rightOne = joystickAxisSteps(0, 15, JOYSTICK_STEP_X);
    expect(rightOne).toEqual({ nextSlot: 1, count: 1, sign: 1 });

    const rightThree = joystickAxisSteps(1, 45, JOYSTICK_STEP_X);
    expect(rightThree).toEqual({ nextSlot: 3, count: 2, sign: 1 });

    const backLeft = joystickAxisSteps(3, 14, JOYSTICK_STEP_X);
    expect(backLeft).toEqual({ nextSlot: 1, count: 2, sign: -1 });

    const negativeLeft = joystickAxisSteps(0, -29, JOYSTICK_STEP_X);
    expect(negativeLeft).toEqual({ nextSlot: -2, count: 2, sign: -1 });
  });

  it('detects dominant edge hold direction and formats Ctrl word-jump chords', () => {
    expect(joystickEdgeDirection(10, 8)).toBeNull();
    expect(joystickEdgeDirection(30, 8)).toBe('right');
    expect(joystickEdgeDirection(-28, 12)).toBe('left');
    expect(joystickEdgeDirection(6, -26)).toBe('up');
    expect(joystickEdgeDirection(5, 32)).toBe('down');

    expect(keyForDirection('left', false)).toEqual(Keys.left);
    expect(keyForDirection('left', true)).toEqual(withModifiers(Keys.left, ['ctrl']));
    expect(keyForDirection('right', true)).toEqual(withModifiers(Keys.right, ['ctrl']));
  });
});

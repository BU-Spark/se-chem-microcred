import { fireEvent, render, screen } from '@testing-library/react';

import CourseCardMenu from './CourseCardMenu';

describe('CourseCardMenu', () => {
  function renderMenu(onArchive = jest.fn()) {
    render(
      <div>
        <p>Outside</p>
        <CourseCardMenu
          courseTitle="Chemistry 101"
          items={[
            { label: 'Archive', icon: 'lucide:archive', onSelect: onArchive },
            { label: 'Delete', icon: 'lucide:trash-2', onSelect: jest.fn(), danger: true, disabled: true },
          ]}
        />
      </div>
    );
    return screen.getByRole('button', { name: 'Actions for Chemistry 101' });
  }

  it('opens, runs the chosen item, and closes', () => {
    const onArchive = jest.fn();
    const trigger = renderMenu(onArchive);

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the trigger', () => {
    const trigger = renderMenu();
    fireEvent.click(trigger);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes on a click outside', () => {
    const trigger = renderMenu();
    fireEvent.click(trigger);

    fireEvent.mouseDown(screen.getByText('Outside'));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

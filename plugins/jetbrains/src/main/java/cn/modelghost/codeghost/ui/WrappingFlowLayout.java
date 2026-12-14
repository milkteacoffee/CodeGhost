package cn.modelghost.codeghost.ui;

import java.awt.Component;
import java.awt.Container;
import java.awt.Dimension;
import java.awt.FlowLayout;

/** Keep control groups usable when the IDE tool window is resized. */
public final class WrappingFlowLayout extends FlowLayout {
    public WrappingFlowLayout(int gap) { super(FlowLayout.LEFT, gap, gap); }

    @Override public Dimension preferredLayoutSize(Container parent) { return measure(parent); }
    @Override public Dimension minimumLayoutSize(Container parent) { return measure(parent); }

    private Dimension measure(Container parent) {
        synchronized (parent.getTreeLock()) {
            var insets = parent.getInsets();
            int available = parent.getWidth() - insets.left - insets.right - getHgap() * 2;
            if (available <= 0) { available = Integer.MAX_VALUE; }
            int rowWidth = 0;
            int rowHeight = 0;
            int width = 0;
            int height = 0;
            for (Component child : parent.getComponents()) {
                if (!child.isVisible()) { continue; }
                Dimension size = child.getPreferredSize();
                int next = rowWidth == 0 ? size.width : rowWidth + getHgap() + size.width;
                if (next > available && rowWidth > 0) {
                    width = Math.max(width, rowWidth);
                    height += rowHeight + getVgap();
                    rowWidth = 0;
                    rowHeight = 0;
                }
                rowWidth += (rowWidth == 0 ? 0 : getHgap()) + size.width;
                rowHeight = Math.max(rowHeight, size.height);
            }
            width = Math.max(width, rowWidth);
            height += rowHeight;
            return new Dimension(width + insets.left + insets.right + getHgap() * 2,
                height + insets.top + insets.bottom + getVgap() * 2);
        }
    }
}

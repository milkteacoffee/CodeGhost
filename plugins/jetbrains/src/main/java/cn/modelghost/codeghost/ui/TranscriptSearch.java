package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.FlowLayout;
import javax.swing.AbstractAction;
import javax.swing.BorderFactory;
import javax.swing.Icon;
import javax.swing.JButton;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.JTextField;
import javax.swing.KeyStroke;
import javax.swing.event.DocumentEvent;
import javax.swing.event.DocumentListener;

public final class TranscriptSearch extends JPanel {
    private final JTextField query = new JTextField();
    private final JLabel matches = new JLabel();

    public TranscriptSearch(ChatTranscript transcript, Icon previous, Icon next, Icon close) {
        super(new BorderLayout(6, 0));
        setOpaque(false);
        setBorder(BorderFactory.createEmptyBorder(4, 4, 6, 4));
        query.setBorder(BorderFactory.createEmptyBorder(5, 7, 5, 7));
        query.setToolTipText("搜索已加载的对话 · Enter 下一处 · Esc 关闭");
        query.getAccessibleContext().setAccessibleName("搜索已加载的对话");
        matches.putClientProperty("html.disable", Boolean.TRUE);
        JPanel actions = new JPanel(new FlowLayout(FlowLayout.RIGHT, 2, 0));
        actions.setOpaque(false); actions.add(matches);
        JButton back = button(previous, "上一处");
        JButton forward = button(next, "下一处");
        JButton dismiss = button(close, "关闭搜索");
        back.addActionListener(event -> matches.setText(transcript.find(query.getText(), -1)));
        forward.addActionListener(event -> matches.setText(transcript.find(query.getText(), 1)));
        dismiss.addActionListener(event -> { query.setText(""); setVisible(false); });
        actions.add(back); actions.add(forward); actions.add(dismiss);
        add(query, BorderLayout.CENTER); add(actions, BorderLayout.EAST);
        query.getDocument().addDocumentListener(new DocumentListener() {
            private void update() { matches.setText(transcript.find(query.getText(), 0)); }
            @Override public void insertUpdate(DocumentEvent event) { update(); }
            @Override public void removeUpdate(DocumentEvent event) { update(); }
            @Override public void changedUpdate(DocumentEvent event) { update(); }
        });
        query.addActionListener(event -> forward.doClick());
        query.getInputMap().put(KeyStroke.getKeyStroke("ESCAPE"), "dismiss-search");
        query.getActionMap().put("dismiss-search", new AbstractAction() {
            @Override public void actionPerformed(java.awt.event.ActionEvent event) { dismiss.doClick(); }
        });
        setVisible(false);
    }

    public void open() { setVisible(true); revalidate(); query.requestFocusInWindow(); query.selectAll(); }

    private static JButton button(Icon icon, String description) {
        JButton value = new JButton(icon);
        ContextBar.compactButton(value); value.setToolTipText(description);
        value.getAccessibleContext().setAccessibleName(description);
        return value;
    }
}

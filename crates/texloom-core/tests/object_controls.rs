use texloom_core::adapters::{apply, describe};

fn document(body: &str) -> String {
    format!("\\documentclass{{article}}\r\n\\begin{{document}}\r\n{body}\r\n\\end{{document}}\r\n")
}

fn control(source: &str, kind: &str) -> usize {
    describe(source)
        .into_iter()
        .find(|item| item.kind == kind)
        .unwrap()
        .id
}

#[test]
fn changing_one_repeated_cell_preserves_formatting_rules_escapes_and_labels() {
    let source = document(concat!(
        "\\begin{table}[htbp]\r\n\\centering\r\n",
        "\\begin{tabular}{|>{\\bfseries}l|p{2cm}|}\r\n",
        "\\hline\r\nA \\& B & \\textit{A \\& B} \\\\\r\n",
        "Café & A \\& B \\\\\r\n\\hline\r\n",
        "\\end{tabular}\r\n\\caption{Keep me}\\label{tab:one}\r\n\\end{table}"
    ));
    let id = control(&source, "table-grid");
    let updated = apply(&source, &source, id, "cell_0_1", "50% & x_y").unwrap();
    assert_eq!(
        updated,
        source.replace(r"\textit{A \& B}", r"\textit{50\% \& x\_y}")
    );
    assert_eq!(
        apply(&source, &source, id, "table_caption", "R&D").unwrap(),
        source.replace("Keep me", r"R\&D")
    );
    for (key, value) in [
        ("cell_0_0", r"\emph{nested}"),
        ("cell_0_2", "outside"),
        ("up_0_0", ""),
        ("delrow_0_0", "ignored"),
        ("cell_0_0_extra", "text"),
    ] {
        assert!(apply(&source, &source, id, key, value).is_err(), "{key}");
    }
    assert!(apply(&updated, &source, id, "cell_0_0", "stale").is_err());
}

#[test]
fn swapping_grid_axes_preserves_column_modifiers_row_rules_and_unequal_cell_widths() {
    let source = document(concat!(
        "\\begin{tabular}{|>{\\bfseries}l|p{2cm}|}\r\n",
        "Short & A longer cell \\\\\r\n\\hline\r\n",
        "123 & Café\r\n\\end{tabular}"
    ));
    let id = control(&source, "table-grid");
    let moved = apply(&source, &source, id, "right_0_0", "").unwrap();
    assert_eq!(
        moved,
        source
            .replace(r"|>{\bfseries}l|p{2cm}|", r"|p{2cm}|>{\bfseries}l|")
            .replace("Short & A longer cell", "A longer cell & Short")
            .replace("123 & Café", "Café & 123")
    );
    assert_eq!(apply(&moved, &moved, id, "left_1_1", "").unwrap(), source);
    let moved = apply(&source, &source, id, "down_0_1", "").unwrap();
    assert!(moved.contains("123 & Café \\\\\r\n\\hline\r\nShort & A longer cell\r\n"));
    assert_eq!(apply(&moved, &moved, id, "up_1_1", "").unwrap(), source);
    let wider = apply(&source, &source, id, "addcol_1_0", "").unwrap();
    assert_eq!(apply(&wider, &wider, id, "delcol_0_1", "").unwrap(), source);
    let taller = apply(&source, &source, id, "addrow_0_1", "").unwrap();
    assert!(taller.contains("Short & A longer cell \\\\\r\n{} & {} \\\\\r\n\\hline"));
    let shorter = apply(&taller, &taller, id, "delrow_1_0", "").unwrap();
    assert_eq!(shorter, source);
}

#[test]
fn only_bounded_unambiguous_table_cells_are_offered() {
    for body in [
        r"\begin{tabular}{ll}A \& B\end{tabular}",
        r"\begin{tabular}{ll}A & $x+y$\end{tabular}",
        r"\begin{tabular}{ll}\multicolumn{2}{c}{Title}\end{tabular}",
        r"\begin{tabular}{ll}A & \custom{B}\end{tabular}",
        r"\begin{tabular}{ll}A & B \\[2pt] C & D\end{tabular}",
        r"\begin{tabular}{ll}A & B\end{array}",
        r"\begin{tabular}{lllllllll}A&B&C&D&E&F&G&H&I\end{tabular}",
    ] {
        assert!(
            !describe(&document(body))
                .iter()
                .any(|item| item.kind == "table-grid"),
            "{body}"
        );
    }
}

#[test]
fn captions_and_moves_follow_the_whole_figure_including_label_and_comments() {
    let first = concat!(
        "\\begin{figure}[ht]\r\n\\centering\r\n",
        "\\includegraphics{images/same.png} % A\r\n",
        "\\caption{First}\\label{fig:one}\r\n\\end{figure}"
    );
    let next = concat!(
        "\\begin{figure}\r\n\\includegraphics{images/same.png}\r\n",
        "\\caption{Second}\\label{fig:two}\r\n\\end{figure}"
    );
    let gap = "\r\n% preserve between figures\r\n";
    let source = document(&format!("{first}{gap}{next}"));
    let id = control(&source, "image");
    assert_eq!(
        apply(&source, &source, id, "figure_caption", "A & B, 50%").unwrap(),
        source.replace("First", r"A \& B, 50\%")
    );
    assert_eq!(
        apply(&source, &source, id, "figure_later", "").unwrap(),
        document(&format!("{next}{gap}{first}"))
    );
    let separate = document(&format!("{first}\r\nIntervening prose\r\n{next}"));
    assert!(apply(&separate, &separate, id, "figure_later", "").is_err());
    assert!(apply(&source, &source, id, "figure_caption", r"\ref{elsewhere}").is_err());
}

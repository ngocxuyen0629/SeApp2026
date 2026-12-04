from app.analysis.benchmark_arxiv import read_html


def test_native_table_retains_grouped_header_and_section_scope():
    body = b"""<article><p>Our paper compares representations with the same data in
    multiple settings and describes all benchmark conditions used in the main
    experiment.</p>
    <figure><table>
      <tr><th rowspan="2">Model</th><th>kNN</th><th colspan="2">linear</th></tr>
      <tr><td>val</td><td>val</td><td>ReaL</td></tr>
      <tr><td colspan="4">Self-supervised</td></tr>
      <tr><td>ViT-g/14</td><td>83.5</td><td>86.5</td><td>89.6</td></tr>
    </table><figcaption>Table 4: ImageNet-1k validation.</figcaption></figure>
    </article>"""

    _, tables = read_html(body)
    assert [(table["scope"], table["rows"]) for table in tables] == [
        ("Self-supervised", [["Model", "kNN | val", "linear | val", "linear | ReaL"],
                             ["ViT-g/14", "83.5", "86.5", "89.6"]]),
    ]


def test_native_table_keeps_model_on_column_and_skips_mathml_annotation():
    body = """<article><p>Our paper compares representations with the same data in
    multiple settings and describes all benchmark conditions used in the main
    experiment.</p>
    <figure><table>
      <tr><td>Dataset</td><td>Authors</td><td>Other authors</td></tr>
      <tr><td></td><td>(ViT-H/14)</td><td>(ViT-L/16)</td></tr>
      <tr><td colspan="3">Validation</td></tr>
      <tr><td>ImageNet</td><td><math><semantics><mrow><mn>88.55</mn><mo>±</mo>
      <mn>0.04</mn></mrow><annotation encoding="application/x-tex">88.55\\pm0.04</annotation>
      </semantics></math></td><td>78.9</td></tr>
    </table><figcaption>Table 2: Accuracy on image classification datasets.</figcaption></figure>
    </article>""".encode()

    _, tables = read_html(body)
    assert [table["rows"] for table in tables] == [
        [["Dataset", "Authors | (ViT-H/14)", "Other authors | (ViT-L/16)"],
         ["ImageNet", "88.55± 0.04", "78.9"]],
    ]


def test_native_table_carries_explicit_model_rowspan_without_copying_a_score():
    body = b"""<article><p>We report detailed benchmark results for our evaluated
    methods and compare the error between controlled and difficult image subsets.
    Each value in this table is an author-run measurement.</p>
    <figure><table>
      <tr><th>Model</th><th>Subset</th><th>EM</th></tr>
      <tr><th rowspan="2" scope="rowgroup">Baseline</th><td>Focused</td><td>31.91</td></tr>
      <tr><td>Cluttered</td><td>33.14</td></tr>
    </table><figcaption>Table 4: Detailed results.</figcaption></figure>
    <figure><table>
      <tr><th>Model</th><th>EM</th><th>MAE</th></tr>
      <tr><td>Other</td><td colspan="2">99</td></tr>
    </table><figcaption>Table 5: Ambiguous result.</figcaption></figure>
    </article>"""

    _, tables = read_html(body)
    assert [table["rows"] for table in tables] == [
        [["Model", "Subset", "EM"], ["Baseline", "Focused", "31.91"], ["Baseline", "Cluttered", "33.14"]],
    ]


def test_latexml_span_table_keeps_column_and_reasoning_section_aligned():
    body = b"""<article><p>We report the primary measurements for our own
    models and discuss how distinct inference procedures affect the same benchmark.</p>
    <figure class="ltx_table">
      <span class="ltx_tabular">
        <span class="ltx_tr">
          <span class="ltx_td ltx_rowspan_2"><span>Model</span></span>
          <span class="ltx_td ltx_rowspan_2">Size</span>
          <span class="ltx_td ltx_colspan_2">English Benchmarks</span>
          <span class="ltx_td ltx_colspan_2">Chinese Benchmarks</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td">GSM8K</span><span class="ltx_td">MATH</span>
          <span class="ltx_td">MGSM-zh</span><span class="ltx_td">CMATH</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td ltx_colspan_6 ltx_border_tt">Chain-of-Thought Reasoning</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td ltx_colspan_6 ltx_border_t">Open-Source Model</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td"><span>DeepSeekMath-RL</span></span><span class="ltx_td">7B</span>
          <span class="ltx_td"><span>88.2%</span></span><span class="ltx_td">51.7%</span>
          <span class="ltx_td">79.6%</span><span class="ltx_td">88.8%</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td ltx_colspan_6 ltx_border_tt">Tool-Integrated Reasoning</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td ltx_colspan_6 ltx_border_t">Open-Source Model</span>
        </span>
        <span class="ltx_tr">
          <span class="ltx_td">DeepSeekMath-RL</span><span class="ltx_td">7B</span>
          <span class="ltx_td">86.7%</span><span class="ltx_td">58.8%</span>
          <span class="ltx_td">78.4%</span><span class="ltx_td">87.6%</span>
        </span>
      </span>
      <figcaption><span>Table 5:</span> Performance on reasoning benchmarks.</figcaption>
    </figure></article>"""

    text, tables = read_html(body)

    assert 'DeepSeekMath-RL | 7B | 88.2% | 51.7%' in text
    assert [table['scope'] for table in tables] == [
        'Chain-of-Thought Reasoning | Open-Source Model',
        'Tool-Integrated Reasoning | Open-Source Model',
    ]
    assert all(table['caption'] == 'Table 5: Performance on reasoning benchmarks.' for table in tables)
    assert [table['rows'][0] for table in tables] == [
        ['Model', 'Size', 'GSM8K', 'MATH', 'MGSM-zh', 'CMATH'],
    ] * 2
    assert [table['rows'][1][2] for table in tables] == ['88.2%', '86.7%']


def test_latexml_does_not_treat_partially_merged_measurements_as_cells():
    body = b"""<article><p>A discussion of our evaluation accompanies the table.
    Its numerical results are available in the text for manual inspection when necessary.</p>
    <figure class="ltx_table">
      <span class="ltx_tabular">
        <span class="ltx_tr"><span class="ltx_th">Model</span>
          <span class="ltx_th">GSM8K</span><span class="ltx_th">MATH</span></span>
        <span class="ltx_tr"><span class="ltx_td">Method</span>
          <span class="ltx_td ltx_colspan_2">81.2%</span></span>
      </span>
      <figcaption>Table 2: Accuracy by benchmark.</figcaption>
    </figure></article>"""

    text, tables = read_html(body)

    assert '81.2%' in text
    assert tables == []
def test_native_table_retains_inline_headers_without_accepting_nested_grids():
    from app.analysis.benchmark_arxiv import read_html

    formatting = ('<span class="ltx_tabular"><span class="ltx_tr"><span class="ltx_td">Dataset</span></span>'
                  '<span class="ltx_tr"><span class="ltx_td">label</span></span></span>')
    nested_grid = formatting.replace('</span></span><span class="ltx_tr">',
                                     '</span><span class="ltx_td">Unexpected</span></span><span class="ltx_tr">')
    def figure(inner):
        return ('<figure><figcaption>Table 1. Original results.</figcaption><table>'
                f'<tr><th>{inner}</th><th>Author Model</th></tr>'
                '<tr><td>DocVQA<math><msub><mrow></mrow><mtext>test</mtext></msub></math></td>'
                '<td>95.7</td></tr></table></figure>')

    introduction = '<article><p>We report model results for comparison across several common benchmarks.</p>'
    html = (introduction + figure(formatting) + figure(nested_grid) + '</article>').encode()
    _, tables = read_html(html)
    assert [table['rows'] for table in tables] == [[['Dataset label', 'Author Model'], ['DocVQA test', '95.7']]]



def test_html_uses_printed_table_anchor_for_source_provenance():
    body = b"""<article><p>Our paper compares authors' original measurements on a
    public benchmark and explains the exact dataset setup in several research
    experiments and reports their values.</p>
    <figure id="S3.T5"><table><thead><tr><th>Dataset</th><th>Author model</th></tr></thead>
    <tbody><tr><td>DocVQA test</td><td>95.7</td></tr></tbody></table>
    <figcaption>Table 5: Document understanding benchmark results.</figcaption></figure>
    </article>"""
    _, tables = read_html(body)
    assert tables[0]['anchor'] == 'S3.T5'

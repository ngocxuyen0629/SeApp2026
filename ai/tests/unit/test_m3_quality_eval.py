from datetime import date

from evals import run_m3_quality as quality


def test_pipeline_rejects_cutoff_outside_reference_window():
    tracks = [{'paper_title': 'Example', 'publication_date': '2024-02-05'}]
    assert quality.out_of_window(tracks, date(2023, 12, 1)) == []
    assert quality.out_of_window(tracks, date(2024, 12, 1)) == ['Example']


def test_structured_cells_keep_model_column_and_uncertainty():
    table = {'caption': 'Table 2: Results', 'page': 6,
             'rows': [['Datasets', 'Baseline', 'ViT-H/14'],
                      ['ImageNet validation', '81.1', '88.55 ± 0.04'],
                      ['ImageNet ReaL', '86.3', '90.72']]}
    case = {'benchmark': 'ImageNet', 'metrics': ['top-1']}
    entries = list(quality.table_cells([table], case, 'pdf'))
    gold = {'table': 'Table 2', 'model': 'ViT-H/14', 'score': '88.55',
            'split': 'validation', 'page': 6}
    assert len(entries) == 2
    assert any(quality.same_measurement(gold, entry) and entry['raw_score'] == '88.55 ± 0.04'
               for entry in entries)
    assert not any(quality.same_measurement({**gold, 'model': 'Baseline'}, entry) for entry in entries)


def test_matching_point_estimate_alone_does_not_credit_wrong_row_or_scope():
    gold = {'model': 'DINOv2', 'score': '86.5', 'mode': 'linear',
            'row_contains': 'LVD-142M', 'table': 'Table 4', 'page': 12}
    different = {'model': 'DINOv2', 'score': '86.5 ± 0.02', 'mode': 'linear',
                 'row': 'DINOv2 Scratch', 'table': 'Table 4', 'page': 12}
    assert not quality.same_measurement(gold, different)
    assert quality.same_measurement(gold, {**different, 'row': 'DINOv2 LVD-142M'})


def test_table_groups_keep_subset_and_inherit_only_in_subrow():
    case = {'benchmark': 'CountQA', 'metrics': ['EM', 'exact match']}
    table = {'caption': 'Table 4. CountQA results', 'rows': [
        ['Model', 'Subset', 'EM', 'RA@5%'],
        ['Gemini 2.5 Flash', 'Focused', '31.91 ± 3.51', '36.98'],
        ['', 'Cluttered', '33.14 ± 3.16', '36.66'],
    ]}
    entries = list(quality.table_cells([table], case, 'html'))
    gold = {'model': 'Gemini 2.5 Flash', 'score': '33.14', 'mode': 'cluttered',
            'table': 'Table 4', 'column_contains': 'EM'}
    assert any(quality.same_measurement(gold, entry) for entry in entries)
    assert not any(quality.same_measurement({**gold, 'mode': 'focused'}, entry) for entry in entries)

def test_variant_column_does_not_count_as_original_dataset():
    for benchmark, variant in [('MMLU', 'MMLU-Pro'), ('ImageNet', 'ImageNet ReaL')]:
        table = {'caption': f'Table 2: {benchmark} comparison', 'rows': [['Model', variant], ['Candidate', '84.2']]}
        assert list(quality.table_cells([table], {'benchmark': benchmark}, 'html')) == []

def test_discovery_keeps_original_and_augmented_benchmarks_distinct():
    gold = [{'name': 'HumanEval', 'aliases': ['OpenAI HumanEval']}]
    assert quality.score_discovery(['OpenAI HumanEval'], gold, ['HumanEval+'])['gold_found'] == 1
    result = quality.score_discovery(['HumanEval+'], gold, ['HumanEval+'])
    assert result['gold_found'] == 0
    assert result['negative_hits'] == ['HumanEval+']

def test_vision_layout_preserves_group_and_row_pages_separately(monkeypatch):
    def ground(plan, pages, value, *, cells=None):
        assert value['model'] == 'PULL'
        return {'model': 'PULL', 'metric': 'NDCG', 'score': '0.9060', 'table': 'Table 2',
                'mode': 'Economic Networks', 'split': None, 'page': 19, 'group_page': 18,
                'quote': 'PULL 0.5464 0.7131 0.6502 0.6938 0.9060 0.1886'}

    monkeypatch.setattr(quality.flow.vision, 'ground_table_reading', ground, raising=False)
    observations = quality.grounded_vision_cells(None, [], [{'model': 'PULL'}])
    assert observations[0]['page'] == 19
    assert observations[0]['group_page'] == 18
    assert observations[0]['column'] == 'NDCG'
    assert 'Economic Networks' not in observations[0]['row']

def test_baseline_holdout_checks_exact_measurement_and_provenance():
    tracks = [{'id': 'target', 'paper_title': 'Source paper', 'model': 'Model 7B', 'metric': 'ANLS',
               'split': 'test', 'score': '95.7', 'unit': '%'}]
    row = {'paper_title': 'Source paper', 'model': 'Model-7B', 'metric': 'ANLS',
           'split': 'test', 'score': '95.70', 'unit': '%', 'source_url': 'https://example.test/paper',
           'quote': 'Model-7B | DocVQA test | 95.70'}
    assert quality.verified_baseline_tracks(tracks, [{'results': [row]}]) == ['target']
    for change in ({'split': 'validation'}, {'quote': ''}, {'score': '92.7'}, {'model': 'Model-72B'},
                   {'unit': ''}, {'source_url': 'https:not-a-source'}):
        assert quality.verified_baseline_tracks(tracks, [{'results': [{**row, **change}]}]) == []

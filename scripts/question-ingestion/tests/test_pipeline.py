import unittest

from normalizer import content_hash, extract_formats, normalize_tags, normalize_text
from validator import _rating_difficulty, _spread_indices


class NormalizerTests(unittest.TestCase):
    def test_removes_executable_markup_and_preserves_math_and_code(self):
        text = normalize_text(
            "<p>Use $x^2$.</p><script>alert(1)</script><pre>a  + b\n  c</pre>"
        )
        self.assertIn("$x^2$", text)
        self.assertNotIn("alert", text)
        self.assertIn("a  + b\n  c", text)

    def test_extracts_only_clear_input_and_output_sections(self):
        statement, input_format, output_format, constraints = extract_formats(
            "Problem statement\n\nInput:\nTwo integers.\n\nOutput:\nTheir sum.\n"
            "\nConstraints:\n1 <= n <= 10"
        )
        self.assertEqual(statement, "Problem statement")
        self.assertEqual(input_format, "Two integers.")
        self.assertEqual(output_format, "Their sum.")
        self.assertEqual(constraints, "1 <= n <= 10")

    def test_does_not_extract_partial_format_sections(self):
        original = "Problem statement\n\nInput:\nAn array."
        self.assertEqual(extract_formats(original), (original, "", "", ""))

    def test_normalizes_topics_without_losing_unknown_tags(self):
        self.assertEqual(
            normalize_tags(["dp", "DFS and similar", "new topic"]),
            ["Depth-First Search", "Dynamic Programming", "New Topic"],
        )

    def test_hash_preserves_code_and_math_spacing(self):
        self.assertNotEqual(
            content_hash("A", "x +  y"),
            content_hash("A", "x + y"),
        )


class ValidationTests(unittest.TestCase):
    def test_rating_thresholds_and_unrated(self):
        self.assertEqual(_rating_difficulty(1200), "EASY")
        self.assertEqual(_rating_difficulty(1201), "MEDIUM")
        self.assertEqual(_rating_difficulty(1800), "MEDIUM")
        self.assertEqual(_rating_difficulty(1801), "HARD")
        self.assertEqual(_rating_difficulty(None), "UNRATED")

    def test_caps_spread_generated_test_selection(self):
        indices = _spread_indices(200, 10)
        self.assertEqual(len(indices), 10)
        self.assertEqual(indices[0], 0)
        self.assertEqual(indices[-1], 199)
        self.assertEqual(indices, sorted(set(indices)))


if __name__ == "__main__":
    unittest.main()

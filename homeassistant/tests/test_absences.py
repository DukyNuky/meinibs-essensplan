import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "custom_components/untis_abwesenheit"))
from absences import next_poll, parse_absences  # noqa: E402


class PollTest(unittest.TestCase):
    def test_nur_morgens(self):
        def at(h, m):
            return next_poll(datetime(2027, 1, 13, h, m))
        self.assertEqual(at(6, 0), timedelta(minutes=5))
        self.assertEqual(at(7, 54), timedelta(minutes=5))
        self.assertEqual(at(7, 55), timedelta(hours=22, minutes=5))
        self.assertEqual(at(12, 0), timedelta(hours=18))
        self.assertEqual(at(3, 0), timedelta(hours=3))


class ParseTest(unittest.TestCase):
    def test_umwandlung_ohne_grund(self):
        response = {"data": {"absences": [
            {"startDate": 20270113, "endDate": 20270114, "startTime": 800, "endTime": 1535,
             "reason": "krank", "text": "Fieber", "studentName": "X"},
            {"startDate": 20270111, "endDate": 20270111, "startTime": 0, "endTime": None},
        ]}}
        self.assertEqual(parse_absences(response), [
            {"start_date": "2027-01-11", "end_date": "2027-01-11", "start_time": "00:00", "end_time": "23:59"},
            {"start_date": "2027-01-13", "end_date": "2027-01-14", "start_time": "08:00", "end_time": "15:35"},
        ])

    def test_leere_liste_ist_gueltig(self):
        self.assertEqual(parse_absences({"data": {"absences": []}}), [])

    def test_fehlerantwort_ist_nie_leer(self):
        for bad in ({}, {"data": {}}, {"errorCode": 403}, [], None, {"data": None}):
            with self.assertRaises(ValueError):
                parse_absences(bad)


if __name__ == "__main__":
    unittest.main()

"""Validation: Turtle syntax, SHACL shapes, references to undefined terms, and missing English translations."""

from dataclasses import dataclass, field

from rdflib import RDF, Graph, URIRef
from rdflib.term import Node

from legalgraph import LG, LGO, LGV, shacl
from legalgraph.load import Sources, load_all
from legalgraph.localisation import describe, line_mismatches, orphans, pending
from legalgraph.reasoning import load_rules, stated_inferences


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    triples: int = 0

    @property
    def ok(self) -> bool:
        return not self.errors


def qname(graph: Graph, node: Node) -> str:
    return graph.qname(node) if isinstance(node, URIRef) else str(node)


def undefined_terms(data: Graph, ontology: Graph) -> list[str]:
    """lgo:/lgv: terms the ontology does not define, and lg: resources referenced but never typed."""
    defined = set(ontology.subjects())
    typed = set(data.subjects(RDF.type))
    problems: set[str] = set()
    for subject, predicate, obj in data:
        if isinstance(predicate, URIRef) and predicate.startswith(LGO) and predicate not in defined:
            problems.add(f"Undefined property {qname(data, predicate)} (used on {qname(data, subject)})")
        if not isinstance(obj, URIRef):
            continue
        if obj.startswith(LGO) and obj not in defined:
            problems.add(f"Undefined class {qname(data, obj)} (used on {qname(data, subject)})")
        if obj.startswith(LGV) and obj not in defined:
            problems.add(f"Undefined vocabulary term {qname(data, obj)} (used on {qname(data, subject)})")
        if obj.startswith(LG) and obj not in typed:
            problems.add(f"{qname(data, subject)} refers to {qname(data, obj)}, which no data file defines")
    return sorted(problems)


def shacl_results(data: Graph, ontology: Graph, shapes: Graph, rules: Graph) -> tuple[list[str], list[str]]:
    """Violations and warnings of the shapes, on the data with the ontology and everything the rules infer."""
    found: dict[str, set[str]] = {"Violation": set(), "Warning": set()}
    for result in shacl.validate(data, ontology, shapes, rules):
        where = qname(data, URIRef(result.focus))
        if result.path:
            where += f" {qname(data, URIRef(result.path))}"
        if result.value and result.value_is_iri:
            where += f" ({qname(data, URIRef(result.value))})"
        found[result.severity].add(f"{where}: {result.message or 'violates a shape'}")
    return sorted(found["Violation"]), sorted(found["Warning"])


def shacl_violations(data: Graph, ontology: Graph, shapes: Graph, rules: Graph) -> list[str]:
    return shacl_results(data, ontology, shapes, rules)[0]


def validate(sources: Sources) -> Report:
    data, ontology, shapes, parse_errors = load_all(sources)
    report = Report(triples=len(data))
    report.errors += [f"{error.path}: {error.message}" for error in parse_errors]
    if parse_errors:
        return report
    report.errors += undefined_terms(data, ontology)
    report.errors += stated_inferences(data, ontology)
    violations, warnings = shacl_results(data, ontology, shapes, load_rules(sources))
    report.errors += violations
    report.warnings += warnings
    report.errors += [describe(item, data) for item in pending(data, ontology)]
    report.errors += orphans(data)
    report.errors += line_mismatches(data)
    return report

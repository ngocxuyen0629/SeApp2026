"""HTTP problem type shared by the AI service modules."""


class ApiProblem(Exception):
    def __init__(self, status, code, message, session=None):
        self.status, self.code, self.message, self.session = status, code, message, session
